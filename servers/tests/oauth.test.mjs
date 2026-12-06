// Tests for signing in with Google, Microsoft and GitHub (servers\account,
// oauth.js), with no network: the account Worker runs in Node on SQLite
// made from the migrations, and the three providers are played here by a
// stand-in for fetch that checks what TizCat sends them (client secret,
// return address, PKCE verifier) and answers like they do.
//   node --test servers\tests\oauth.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { D1 } from "./harness.mjs";

const { default: AccountService } = await import("../account/src/index.js");
const { MS_PERSONAL_TENANT, openState, sealState } = await import("../account/src/oauth.js");
const { liveConfig } = await import("../shared/config.js");
const { verifierFor } = await import("../shared/password.js");
const { randomToken, toBase64Url } = await import("../shared/crypto.js");

const ORIGIN = "https://account.tizcat.com";
const PEPPER = "p".repeat(48);
const TEST_SECRET = "t".repeat(40);
const db = new D1();
const wiped = [];
const env = {
  DB: db,
  PASSWORD_PEPPER: PEPPER,
  TEST_SECRET,
  CONFIG: { async get() { return { features: { turnstile: false, email: false, signup: true, socialSignIn: true } }; } },
  REWARDS: { async forget() { return { forgotten: true }; } },
  SYNC: { async wipe(id) { wiped.push(id); return { ok: true }; }, async summary() { return { collections: [] }; } },
  ASSETS: { async fetch() { return new Response("not found", { status: 404 }); } },
  GOOGLE_CLIENT_ID: "g-test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "GOCSPX-test-google",
  MICROSOFT_CLIENT_ID: "11111111-2222-3333-4444-555555555555",
  MICROSOFT_CLIENT_SECRET: "test-microsoft-secret",
  GITHUB_CLIENT_ID: "Ov23testtesttesttest",
  GITHUB_CLIENT_SECRET: "0123456789abcdef0123456789abcdef01234567",
  LINKEDIN_CLIENT_ID: "86testlinkedin",
  LINKEDIN_CLIENT_SECRET: "WPL_AP1.testtesttest.secret==",
  FACEBOOK_APP_ID: "1234567890123456",
  FACEBOOK_APP_SECRET: "fedcba9876543210fedcba9876543210",
};
const worker = new AccountService({}, env);

// --- The providers, played here -------------------------------------------
const pending = new Map();   // code -> what the provider remembers about it
const seen = [];             // every request TizCat made to a provider
const enc = (obj) => toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
const jwt = (claims) => `${enc({ alg: "RS256", kid: "x" })}.${enc(claims)}.c2lnbmF0dXJl`;
const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const SECRETS = {
  google: env.GOOGLE_CLIENT_SECRET, microsoft: env.MICROSOFT_CLIENT_SECRET, github: env.GITHUB_CLIENT_SECRET,
  linkedin: env.LINKEDIN_CLIENT_SECRET, facebook: env.FACEBOOK_APP_SECRET,
};
const IDS = {
  google: env.GOOGLE_CLIENT_ID, microsoft: env.MICROSOFT_CLIENT_ID, github: env.GITHUB_CLIENT_ID,
  linkedin: env.LINKEDIN_CLIENT_ID, facebook: env.FACEBOOK_APP_ID,
};
const TOKEN_URLS = {
  "https://oauth2.googleapis.com/token": "google",
  "https://login.microsoftonline.com/common/oauth2/v2.0/token": "microsoft",
  "https://github.com/login/oauth/access_token": "github",
  "https://www.linkedin.com/oauth/v2/accessToken": "linkedin",
  "https://graph.facebook.com/oauth/access_token": "facebook",
};
const PKCE = ["google", "microsoft", "github"];
let githubUser = null;
let linkedinUser = null;
let facebookUser = null;
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function facebookProof(token) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.FACEBOOK_APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token)));
}

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  seen.push({ url, init });
  const provider = TOKEN_URLS[url];
  if (provider) {
    const form = new URLSearchParams(String(init.body));
    const code = pending.get(form.get("code"));
    const challenge = toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier") || "")));
    const pkceOk = PKCE.includes(provider) ? challenge === code?.challenge : !form.has("code_verifier");
    if (!code || code.provider !== provider || form.get("client_id") !== IDS[provider]
        || form.get("client_secret") !== SECRETS[provider]
        || form.get("redirect_uri") !== `${ORIGIN}/oauth/${provider}/callback`
        || form.get("grant_type") !== "authorization_code" || !pkceOk) {
      return reply({ error: "invalid_grant" }, provider === "github" ? 200 : 400);
    }
    pending.delete(form.get("code"));
    const now = Math.floor(Date.now() / 1000);
    if (provider === "google") {
      return reply({ access_token: "ya29.test", id_token: jwt({
        iss: "https://accounts.google.com", aud: env.GOOGLE_CLIENT_ID, exp: now + 3600, iat: now,
        nonce: code.nonce, email_verified: true, ...code.claims }) });
    }
    if (provider === "microsoft") {
      const tid = code.claims.tid || MS_PERSONAL_TENANT;
      return reply({ access_token: "eyJ.test", id_token: jwt({
        iss: `https://login.microsoftonline.com/${tid}/v2.0`, aud: env.MICROSOFT_CLIENT_ID, exp: now + 3600,
        iat: now, nonce: code.nonce, tid, ...code.claims }) });
    }
    if (provider === "linkedin") {
      linkedinUser = code.claims;
      return reply({ access_token: "li_test", expires_in: 5184000, scope: "openid,profile,email", token_type: "Bearer", id_token: "x.y.z" });
    }
    if (provider === "facebook") {
      facebookUser = code.claims;
      return reply({ access_token: "fb_test", token_type: "bearer", expires_in: 5183944 });
    }
    githubUser = code.claims;
    return reply({ access_token: "gho_test", token_type: "bearer", scope: "read:user,user:email" });
  }
  if (url === "https://api.linkedin.com/v2/userinfo") {
    assert.equal(init.headers.authorization, "Bearer li_test");
    return reply({ name: "Lin Kedin", ...linkedinUser });
  }
  if (url.startsWith("https://graph.facebook.com/me?")) {
    const q = new URL(url).searchParams;
    assert.equal(q.get("access_token"), "fb_test");
    assert.equal(q.get("appsecret_proof"), await facebookProof("fb_test"), "the app secret proof");
    assert.equal(q.get("fields"), "id,name,email");
    return reply({ name: "Face Book", ...facebookUser });
  }
  if (url === "https://api.github.com/user") {
    assert.equal(init.headers.authorization, "Bearer gho_test");
    assert.ok(init.headers["user-agent"], "GitHub needs a User-Agent");
    return reply({ id: githubUser.id, login: githubUser.login || "octo", name: githubUser.name || null });
  }
  if (url === "https://api.github.com/user/emails") {
    return reply(githubUser.emails || []);
  }
  throw new Error(`unexpected fetch ${url}`);
};

// --- Helpers ---------------------------------------------------------------
function request(path, { method = "GET", cookies = {}, body, origin, test: asTest } = {}) {
  const headers = {};
  const jar = Object.entries(cookies).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ");
  if (jar) headers.cookie = jar;
  if (origin) headers.origin = origin;
  if (asTest) headers["x-tizcat-test"] = TEST_SECRET;
  if (body) headers["content-type"] = "application/json";
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
}

function cookieFrom(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    if (pair.slice(0, at) === name) return pair.slice(at + 1);
  }
  return undefined;
}

function cookieLine(response, name) {
  return response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
}

// Start, (the person signs in at the provider), come back. `claims` is what
// the provider will say about them. Answers the page address it ends on.
async function signIn(provider, claims, { session, purpose, then, edit, backSession = session } = {}) {
  const query = new URLSearchParams();
  if (purpose) query.set("purpose", purpose);
  if (then) query.set("then", then);
  const start = await request(`/oauth/${provider}/start?${query}`, { cookies: { "__Host-tz_session": session } });
  assert.equal(start.status, 303);
  const to = new URL(start.headers.get("location"), ORIGIN);
  if (!to.searchParams.get("state")) {
    return { location: start.headers.get("location"), start };
  }
  const state = to.searchParams.get("state");
  const code = `code-${randomToken(8)}`;
  pending.set(code, { provider, claims, nonce: to.searchParams.get("nonce"), challenge: to.searchParams.get("code_challenge") });
  let back = new URLSearchParams({ code, state });
  let flow = cookieFrom(start, "__Host-tz_oauth");
  if (edit) ({ back, flow } = await edit({ back, flow, state }));
  const res = await request(`/oauth/${provider}/callback?${back}`, {
    cookies: { "__Host-tz_oauth": flow, "__Host-tz_session": backSession },
  });
  assert.equal(res.status, 303);
  return { location: res.headers.get("location"), session: cookieFrom(res, "__Host-tz_session"), res, start, to };
}

async function api(path, session, { method = "GET", body } = {}) {
  const res = await request(path, { method, body, cookies: { "__Host-tz_session": session }, origin: ORIGIN });
  return { status: res.status, ...(await res.json()) };
}

const userBy = (email) => db.row("SELECT * FROM users WHERE email = ?", email);
const identitiesOf = (id) => db.db.prepare("SELECT provider, subject, email FROM identities WHERE user_id = ? ORDER BY provider").all(id).map((r) => ({ ...r }));
const AUTH = () => randomToken(32);
const VAULT = () => `v1.${randomToken(12)}.${randomToken(48)}`;

// Alice has a password account (confirmed).
const now = Date.now();
const aliceAuth = AUTH();
const aliceSalt = randomToken(16);
db.db.prepare("INSERT INTO users (id, email, salt, verifier, kdf, vault_key, email_verified, created_at, updated_at, verified_at) VALUES (?, ?, ?, ?, 'pbkdf2-sha256-600000-hkdf-v2', ?, 1, ?, ?, ?)")
  .run("u_alice0000001", "alice@example.com", aliceSalt, await verifierFor(PEPPER, aliceSalt, aliceAuth), VAULT(), now, now, now);

// ---------------------------------------------------------------------------

test("start: the buttons offered, and what is sent to the provider", async () => {
  const checks = await (await request("/v1/account/checks")).json();
  assert.deepEqual(checks.providers, ["google", "microsoft", "github", "linkedin", "facebook"]);
  const noKeys = new AccountService({}, { ...env, GITHUB_CLIENT_SECRET: "" });
  const fewer = await (await noKeys.fetch(new Request(`${ORIGIN}/v1/account/checks`))).json();
  assert.deepEqual(fewer.providers, ["google", "microsoft", "linkedin", "facebook"], "a provider without its secret has no button");

  for (const [provider, host] of [["google", "accounts.google.com"], ["microsoft", "login.microsoftonline.com"], ["github", "github.com"], ["linkedin", "www.linkedin.com"], ["facebook", "www.facebook.com"]]) {
    const res = await request(`/oauth/${provider}/start`);
    assert.equal(res.status, 303);
    const to = new URL(res.headers.get("location"));
    assert.equal(to.host, host);
    const q = to.searchParams;
    assert.equal(q.get("client_id"), IDS[provider]);
    assert.equal(q.get("redirect_uri"), `${ORIGIN}/oauth/${provider}/callback`, "the return address registered with the provider");
    assert.equal(q.get("response_type"), "code");
    if (PKCE.includes(provider)) {
      assert.equal(q.get("code_challenge_method"), "S256");
      assert.match(q.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
    } else {
      assert.equal(q.get("code_challenge"), null, `${provider} takes no PKCE for web apps`);
    }
    assert.match(q.get("state"), /^[A-Za-z0-9_-]{32}$/);
    assert.equal(!!q.get("nonce"), provider === "google" || provider === "microsoft", "OpenID providers get a nonce");
    assert.ok(!res.headers.get("location").includes(SECRETS[provider]), "the secret never goes to the browser");
    const line = cookieLine(res, "__Host-tz_oauth");
    for (const part of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax", "Max-Age=600"]) {
      assert.ok(line.includes(part), `${part} in ${line}`);
    }
  }
  assert.equal((await request("/oauth/google/start", { method: "POST" })).status, 405);
  assert.equal((await request("/oauth/yahoo/start")).status, 404, "only the five providers");
});

test("google: a first sign-in makes a confirmed account with no password", async () => {
  const r = await signIn("google", { sub: "g-100", email: "Sam@Example.com", name: "Sam" });
  assert.equal(r.location, "/#oauth=welcome&p=google");
  assert.ok(r.session, "logged in");
  assert.ok(cookieFrom(r.res, "__Host-tz_known"), "this browser is remembered");
  assert.equal(cookieFrom(r.res, "__Host-tz_oauth"), "", "the sign-in cookie is cleared");
  const sam = userBy("sam@example.com");
  assert.equal(sam.email_verified, 1);
  assert.equal(sam.kdf, "none");
  assert.equal(sam.verifier, "");
  assert.deepEqual(identitiesOf(sam.id), [{ provider: "google", subject: "g-100", email: "sam@example.com" }]);
  const me = await api("/v1/account/me", r.session);
  assert.deepEqual({ ...me.account, createdAt: 0 },
    { email: "sam@example.com", verified: true, createdAt: 0, password: false, syncLock: "none" });
  // No password ever matches it.
  const login = await request("/v1/account/login", { method: "POST", origin: ORIGIN, body: { email: "sam@example.com", authKey: AUTH() } });
  assert.equal(login.status, 401);

  // Next time: the same account, even after the address changed at Google.
  const again = await signIn("google", { sub: "g-100", email: "sam.new@example.com" });
  assert.equal(again.location, "/#oauth=ok&p=google");
  assert.equal(db.row("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'sam%'").n, 1);
  assert.equal(identitiesOf(sam.id)[0].email, "sam.new@example.com");
});

test("joining by email: only when the provider vouches for the address", async () => {
  const alice = userBy("alice@example.com");
  const r = await signIn("google", { sub: "g-alice", email: "alice@example.com" });
  assert.equal(r.location, "/#oauth=ok&p=google");
  assert.deepEqual(identitiesOf(alice.id).map((i) => i.provider), ["google"]);
  assert.equal(userBy("alice@example.com").verifier, alice.verifier, "her password stays");
  const methods = await api("/v1/account/methods", r.session);
  assert.equal(methods.password, true);
  assert.deepEqual(methods.methods.map((m) => m.provider), ["google"]);

  // Not vouched for: no joining, no new account.
  const before = db.row("SELECT COUNT(*) AS n FROM users").n;
  const cases = {
    "google, unconfirmed": ["google", { sub: "g-x1", email: "alice@example.com", email_verified: false }],
    "github, no confirmed primary": ["github", { id: 501, emails: [
      { email: "alice@example.com", primary: true, verified: false },
      { email: "other@example.com", primary: false, verified: true }] }],
    "github, only the noreply address": ["github", { id: 502, emails: [
      { email: "502+octo@users.noreply.github.com", primary: true, verified: true }] }],
    "microsoft work account without xms_edov": ["microsoft", { sub: "m-w1", tid: "aaaaaaaa-0000-0000-0000-000000000001", email: "alice@example.com" }],
    "microsoft personal, no address": ["microsoft", { sub: "m-p0", preferred_username: "+15551234567" }],
  };
  for (const [name, [provider, claims]] of Object.entries(cases)) {
    const out = await signIn(provider, claims);
    assert.equal(out.location, `/#oauth=unverified&p=${provider}`, name);
    assert.equal(out.session, undefined, `${name}: not logged in`);
  }
  assert.equal(db.row("SELECT COUNT(*) AS n FROM users").n, before);
  assert.deepEqual(identitiesOf(alice.id).map((i) => i.provider), ["google"]);

  // Vouched for: Microsoft personal accounts, work accounts with xms_edov, GitHub's confirmed primary.
  assert.equal((await signIn("microsoft", { sub: "m-p1", email: "pat@outlook.com" })).location, "/#oauth=welcome&p=microsoft");
  assert.equal((await signIn("microsoft", { sub: "m-p2", preferred_username: "lee@hotmail.com" })).location, "/#oauth=welcome&p=microsoft");
  assert.equal((await signIn("microsoft", { sub: "m-w2", tid: "aaaaaaaa-0000-0000-0000-000000000002", email: "kim@contoso.com", xms_edov: true })).location, "/#oauth=welcome&p=microsoft");
  assert.equal((await signIn("github", { id: 503, emails: [{ email: "Dev@Example.com", primary: true, verified: true }] })).location, "/#oauth=welcome&p=github");
  assert.ok(userBy("lee@hotmail.com") && userBy("kim@contoso.com") && userBy("dev@example.com"));
});

test("linkedin vouches like Google; facebook never does, so it is added from the account page", async () => {
  // LinkedIn: a confirmed address opens an account; an unconfirmed one does not.
  const li = await signIn("linkedin", { sub: "li-1", email: "Lin@Example.com", email_verified: true });
  assert.equal(li.location, "/#oauth=welcome&p=linkedin");
  assert.deepEqual(identitiesOf(userBy("lin@example.com").id), [{ provider: "linkedin", subject: "li-1", email: "lin@example.com" }]);
  assert.equal((await signIn("linkedin", { sub: "li-2", email: "alice@example.com", email_verified: false })).location,
    "/#oauth=unverified&p=linkedin");
  assert.equal((await signIn("linkedin", { sub: "li-1", email: "lin@example.com", email_verified: true })).location,
    "/#oauth=ok&p=linkedin");

  // Facebook: cannot open an account or join one by email, even a matching one.
  const before = db.row("SELECT COUNT(*) AS n FROM users").n;
  assert.equal((await signIn("facebook", { id: "1001", email: "newface@example.com" })).location, "/#oauth=unverified&p=facebook");
  assert.equal((await signIn("facebook", { id: "1002", email: "alice@example.com" })).location, "/#oauth=unverified&p=facebook");
  assert.equal(db.row("SELECT COUNT(*) AS n FROM users").n, before);
  // Added while logged in, it then signs in to that account.
  const alice = await signIn("google", { sub: "g-alice", email: "alice@example.com" });
  assert.equal((await signIn("facebook", { id: "1002", email: "alice@example.com" }, { session: alice.session, purpose: "link" })).location,
    "/#oauth=added&p=facebook");
  const back = await signIn("facebook", { id: "1002" });
  assert.equal(back.location, "/#oauth=ok&p=facebook");
  assert.equal((await api("/v1/account/me", back.session)).account.email, "alice@example.com");
  // A Facebook ID that is not a number is refused.
  assert.equal((await signIn("facebook", { id: "../me" })).location, "/#oauth=provider&p=facebook");
  await api("/v1/account/methods/facebook", alice.session, { method: "DELETE" });
});

test("an account waiting for confirmation is taken over; its unconfirmed password goes", async () => {
  db.db.prepare("INSERT INTO users (id, email, salt, verifier, kdf, vault_key, email_verified, created_at, updated_at) VALUES ('u_wait00000001', 'wait@example.com', 's', 'v', 'k', ?, 0, ?, ?)")
    .run(VAULT(), now, now);
  db.db.prepare("INSERT INTO email_tokens (token_hash, user_id, kind, created_at, expires_at) VALUES ('t-wait', 'u_wait00000001', 'verify', ?, ?)").run(now, now + 3600_000);
  const r = await signIn("github", { id: 600, emails: [{ email: "wait@example.com", primary: true, verified: true }] });
  assert.equal(r.location, "/#oauth=welcome&p=github");
  const w = userBy("wait@example.com");
  assert.equal(w.id, "u_wait00000001");
  assert.equal(w.email_verified, 1);
  assert.equal(w.kdf, "none");
  assert.equal(w.verifier, "");
  assert.equal(w.vault_key, null);
  assert.equal(db.row("SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = 'u_wait00000001'").n, 0, "its links no longer work");
});

test("the provider's answer is used only by the browser that asked, once, untouched", async () => {
  const outcomes = {};
  const tryWith = async (name, edit, claims = {}) => {
    outcomes[name] = (await signIn("google", { sub: "g-evil", email: "victim@example.com", ...claims }, { edit })).location;
  };
  await tryWith("no cookie", async ({ back }) => ({ back, flow: undefined }));
  await tryWith("another state", async ({ back, flow }) => { back.set("state", randomToken(24)); return { back, flow }; });
  await tryWith("cookie changed", async ({ back, flow }) => ({ back, flow: flow.replace(/^./, (c) => (c === "A" ? "B" : "A")) }));
  await tryWith("cookie made elsewhere", async ({ back, flow, state }) => {
    const data = await openState(PEPPER, flow);
    return { back, flow: await sealState("q".repeat(48), { ...data, s: state }) };
  });
  await tryWith("cookie too old", async ({ back, flow }) => {
    const data = await openState(PEPPER, flow);
    return { back, flow: await sealState(PEPPER, { ...data, e: Date.now() - 1 }) };
  });
  await tryWith("cookie for another provider", async ({ back, flow }) => {
    const data = await openState(PEPPER, flow);
    return { back, flow: await sealState(PEPPER, { ...data, p: "github" }) };
  });
  for (const name of Object.keys(outcomes)) {
    assert.equal(outcomes[name], "/#oauth=expired&p=google", name);
  }
  assert.equal((await signIn("google", {}, { edit: async ({ back, flow }) => {
    back.delete("code"); back.set("error", "access_denied"); return { back, flow };
  } })).location, "/#oauth=cancelled&p=google");
  // Claims that do not fit: another app's token, the wrong nonce, the wrong issuer, expired.
  const bad = {
    "other audience": ["google", { sub: "g-b1", email: "b1@example.com", aud: "someone-else" }],
    "wrong nonce": ["google", { sub: "g-b2", email: "b2@example.com", nonce: "not-it" }],
    "wrong issuer": ["google", { sub: "g-b3", email: "b3@example.com", iss: "https://evil.example" }],
    "expired": ["google", { sub: "g-b4", email: "b4@example.com", exp: Math.floor(Date.now() / 1000) - 600 }],
    "microsoft issuer of another tenant": ["microsoft", { sub: "m-b5", email: "b5@outlook.com", iss: "https://login.microsoftonline.com/aaaaaaaa-0000-0000-0000-000000000009/v2.0" }],
  };
  for (const [name, [provider, claims]] of Object.entries(bad)) {
    assert.equal((await signIn(provider, claims)).location, `/#oauth=provider&p=${provider}`, name);
  }
  // A code is good once (the provider refuses a second use).
  let replay;
  const once = await signIn("google", { sub: "g-once", email: "once@example.com" }, {
    edit: async (x) => { replay = { back: new URLSearchParams(x.back), flow: x.flow }; return x; },
  });
  assert.equal(once.location, "/#oauth=welcome&p=google");
  const again = await request(`/oauth/google/callback?${replay.back}`, { cookies: { "__Host-tz_oauth": replay.flow } });
  assert.equal(again.headers.get("location"), "/#oauth=provider&p=google");
  assert.equal(db.row("SELECT COUNT(*) AS n FROM users WHERE email IN ('victim@example.com', 'b1@example.com', 'b2@example.com', 'b3@example.com', 'b4@example.com', 'b5@outlook.com')").n, 0);
});

test("adding and removing ways to sign in from the account page", async () => {
  const login = await signIn("google", { sub: "g-alice", email: "alice@example.com" });
  const session = login.session;
  const alice = userBy("alice@example.com");

  // Add GitHub: its address does not matter, she proved the account first.
  const added = await signIn("github", { id: 700, emails: [] }, { session, purpose: "link" });
  assert.equal(added.location, "/#oauth=added&p=github");
  assert.deepEqual(identitiesOf(alice.id).map((i) => i.provider), ["github", "google"]);
  // The same GitHub again; another person's GitHub; a second Google.
  assert.equal((await signIn("github", { id: 700 }, { session, purpose: "link" })).location, "/#oauth=already&p=github");
  assert.equal((await signIn("github", { id: 503 }, { session, purpose: "link" })).location, "/#oauth=taken&p=github");
  assert.equal((await signIn("google", { sub: "g-alice-2" }, { session, purpose: "link" })).location, "/#oauth=one-each&p=google");
  assert.equal((await signIn("github", { id: 702 }, { session, purpose: "link" })).location, "/#oauth=one-each&p=github");
  // Logged out, or another account logged in by the time it comes back.
  assert.equal((await signIn("github", { id: 701 }, { purpose: "link" })).location, "/#oauth=logged-out&p=github");
  const other = await signIn("google", { sub: "g-100" });
  assert.equal((await signIn("microsoft", { sub: "m-z" }, { session, purpose: "link", backSession: other.session })).location,
    "/#oauth=logged-out&p=microsoft");
  assert.equal((await signIn("microsoft", { sub: "m-z" }, { session, purpose: "link" })).location, "/#oauth=added&p=microsoft");

  // Remove: from this site only; never the last way in.
  const viaOtherSite = await request("/v1/account/methods/github", { method: "DELETE", cookies: { "__Host-tz_session": session }, origin: "https://evil.example" });
  assert.equal(viaOtherSite.status, 403);
  assert.equal((await api("/v1/account/methods/github", session, { method: "DELETE" })).ok, true);
  assert.equal((await api("/v1/account/methods/microsoft", session, { method: "DELETE" })).ok, true);
  assert.equal((await api("/v1/account/methods/google", session, { method: "DELETE" })).ok, true, "she still has her password");
  assert.deepEqual(identitiesOf(alice.id), []);

  const sam = userBy("sam@example.com");
  const last = await api("/v1/account/methods/google", other.session, { method: "DELETE" });
  assert.equal(last.status, 409);
  assert.equal(last.error.code, "last_method");
  assert.equal(identitiesOf(sam.id).length, 1);
});

test("sync passphrase: accounts with no password lock their sync key with one", async () => {
  const { session } = await signIn("google", { sub: "g-pass", email: "pass@example.com" });
  const user = () => userBy("pass@example.com");
  const auth = AUTH();
  const vault = VAULT();
  // Unlocking before one is chosen fails.
  assert.equal((await api("/v1/account/unlock", session, { method: "POST", body: { authKey: auth } })).status, 401);
  const set = await api("/v1/account/sync-passphrase", session, { method: "POST", body: { authKey: auth, vaultKey: vault } });
  assert.equal(set.ok, true);
  assert.equal(user().vault_key, vault);
  assert.equal((await api("/v1/account/me", session)).account.syncLock, "passphrase");
  // The passphrase unlocks the sync key; another one does not; it is no password.
  const unlocked = await api("/v1/account/unlock", session, { method: "POST", body: { authKey: auth } });
  assert.equal(unlocked.vaultKey, vault);
  const wrong = await api("/v1/account/unlock", session, { method: "POST", body: { authKey: AUTH() } });
  assert.equal(wrong.status, 401);
  assert.match(wrong.error.message, /sync passphrase/);
  const login = await request("/v1/account/login", { method: "POST", origin: ORIGIN, body: { email: "pass@example.com", authKey: auth } });
  assert.equal(login.status, 401, "the passphrase does not log in");
  // Chosen once; a forgotten one is replaced, which clears the synced copy and signs out TizCat browsers.
  db.db.prepare("INSERT INTO devices (id, token_hash, user_id, name, created_at, last_seen_at) VALUES ('d_pass0000001', 'tp', ?, 'TizCat', ?, ?)").run(user().id, now, now);
  assert.equal((await api("/v1/account/sync-passphrase", session, { method: "POST", body: { authKey: AUTH(), vaultKey: VAULT() } })).status, 409);
  const next = VAULT();
  const replaced = await api("/v1/account/sync-passphrase", session, { method: "POST", body: { authKey: AUTH(), vaultKey: next, replace: true } });
  assert.equal(replaced.ok, true);
  assert.equal(user().vault_key, next);
  assert.ok(wiped.includes(user().id));
  assert.ok(db.row("SELECT revoked_at FROM devices WHERE id = 'd_pass0000001'").revoked_at);
  // Password accounts use their password, not a passphrase.
  const alice = await signIn("google", { sub: "g-alice", email: "alice@example.com" });
  const refused = await api("/v1/account/sync-passphrase", alice.session, { method: "POST", body: { authKey: AUTH(), vaultKey: VAULT() } });
  assert.equal(refused.error.code, "has_password");
  const aliceUnlock = await api("/v1/account/unlock", alice.session, { method: "POST", body: { authKey: aliceAuth } });
  assert.ok(aliceUnlock.vaultKey, "after a Google sign-in, her password unlocks her sync key");
});

test("a password reset gives an account with no password a password", async () => {
  const { session } = await signIn("github", { id: 800, emails: [{ email: "reset@test.tizcat.com", primary: true, verified: true }] });
  await api("/v1/account/sync-passphrase", session, { method: "POST", body: { authKey: AUTH(), vaultKey: VAULT() } });
  const forgot = await request("/v1/account/forgot-password", { method: "POST", origin: ORIGIN, test: true, body: { email: "reset@test.tizcat.com" } });
  const token = (await forgot.json()).test.token;
  const auth = AUTH();
  const done = await request("/v1/account/reset-password", { method: "POST", origin: ORIGIN, body: { token, email: "reset@test.tizcat.com", authKey: auth, vaultKey: VAULT() } });
  assert.equal(done.status, 200);
  const u = userBy("reset@test.tizcat.com");
  assert.notEqual(u.kdf, "none");
  assert.equal(u.sync_verifier, null);
  assert.equal(u.sync_salt, null);
  const login = await request("/v1/account/login", { method: "POST", origin: ORIGIN, body: { email: "reset@test.tizcat.com", authKey: auth } });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).account.syncLock, "password");
  assert.equal(identitiesOf(u.id).length, 1, "GitHub stays");
});

test("deleting an account with no password: the email typed and a recent sign-in", async () => {
  const { session } = await signIn("microsoft", { sub: "m-del", email: "del@outlook.com" });
  const id = userBy("del@outlook.com").id;
  const wrong = await api("/v1/account/me", session, { method: "DELETE", body: { email: "someone@outlook.com" } });
  assert.equal(wrong.error.code, "wrong_email");
  db.db.prepare("UPDATE sessions SET created_at = ? WHERE user_id = ?").run(Date.now() - 11 * 60_000, id);
  const stale = await api("/v1/account/me", session, { method: "DELETE", body: { email: "del@outlook.com" } });
  assert.equal(stale.error.code, "sign_in_again");
  const fresh = await signIn("microsoft", { sub: "m-del" }, { then: "delete" });
  assert.equal(fresh.location, "/#oauth=ok&p=microsoft&then=delete");
  const gone = await api("/v1/account/me", fresh.session, { method: "DELETE", body: { email: "Del@Outlook.com" } });
  assert.equal(gone.ok, true);
  assert.equal(userBy("del@outlook.com"), null);
  assert.deepEqual(identitiesOf(id), [], "its sign-in methods go too");
  // A password account still needs its password.
  const alice = await signIn("google", { sub: "g-alice", email: "alice@example.com" });
  const noPassword = await api("/v1/account/me", alice.session, { method: "DELETE", body: { email: "alice@example.com" } });
  assert.equal(noPassword.error.code, "wrong_password");
  assert.ok(userBy("alice@example.com"));
});

test("suspended accounts, closed sign-ups, the sync button's return", async () => {
  const alice = userBy("alice@example.com");
  db.db.prepare("UPDATE users SET suspended_at = ? WHERE id = ?").run(Date.now(), alice.id);
  const r = await signIn("google", { sub: "g-alice", email: "alice@example.com" });
  assert.equal(r.location, "/#oauth=suspended&p=google");
  assert.equal(r.session, undefined);
  db.db.prepare("UPDATE users SET suspended_at = NULL WHERE id = ?").run(alice.id);

  const config = await liveConfig(env);
  config.features.signup = false;
  try {
    assert.equal((await signIn("google", { sub: "g-new", email: "new@example.com" })).location, "/#oauth=signup-closed&p=google");
    assert.equal(userBy("new@example.com"), null);
    assert.equal((await signIn("google", { sub: "g-100" })).location, "/#oauth=ok&p=google", "existing accounts still sign in");
  } finally {
    config.features.signup = true;
  }
  assert.equal((await signIn("google", { sub: "g-100" }, { then: "sync" })).location, "/#oauth=ok&p=google&then=sync");
  assert.equal((await signIn("google", { sub: "g-100" }, { then: "elsewhere" })).location, "/#oauth=ok&p=google");
  config.features.socialSignIn = false;
  try {
    assert.equal((await request("/oauth/google/start")).headers.get("location"), "/#oauth=off&p=google");
    assert.deepEqual((await (await request("/v1/account/checks")).json()).providers, []);
  } finally {
    config.features.socialSignIn = true;
  }
});
