// Tests for the admin page (servers\admin) and the account part's admin
// calls, with no network and no Cloudflare: the real code of both Workers
// runs in Node against an in-memory SQLite database made from the account
// migrations, and the Cloudflare Access tokens are signed here with a test
// key.
//   node --test servers\tests\admin.test.mjs
// (Node 22.15 or newer: node:sqlite and module.registerHooks.)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Workers import "cloudflare:workers"; in Node it is a small stand-in.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class WorkerEntrypoint{constructor(ctx,env){this.ctx=ctx;this.env=env;}}",
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});

const { default: AccountService } = await import("../account/src/index.js");
const admin = (await import("../admin/src/index.js")).default;
const { csvCell, listFilters } = await import("../admin/src/index.js");
const { setKeySource, staffFor } = await import("../admin/src/access.js");
const { accountKeys, verifierFor } = await import("../shared/password.js");
const { randomToken, toBase64Url } = await import("../shared/crypto.js");

// --- D1 on SQLite --------------------------------------------------------
class Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Statement(this.db, this.sql, params);
  }
  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { meta: { changes: Number(r.changes) } };
  }
}

class D1 {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    const dir = new URL("../account/migrations/", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      this.db.exec(readFileSync(new URL(f, dir), "utf8"));
    }
  }
  prepare(sql) {
    return new Statement(this.db, sql);
  }
  async batch(statements) {
    this.db.exec("BEGIN");
    try {
      const out = [];
      for (const s of statements) {
        out.push(/^\s*SELECT/i.test(s.sql) ? await s.all() : { ...(await s.run()), results: [] });
      }
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  row(sql, ...params) {
    return this.db.prepare(sql).get(...params) ?? null;
  }
}

// --- Access tokens -------------------------------------------------------
const TEAM = "tizcat.cloudflareaccess.com";
const AUD = "a".repeat(64);
const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true, ["sign", "verify"]);
const other = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
let keyFetches = 0;
setKeySource(async (team) => {
  assert.equal(team, TEAM);
  keyFetches++;
  return [jwk];
});

const enc = (obj) => toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
async function token(claims = {}, { key = pair.privateKey, header = {} } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = enc({ alg: "RS256", kid: "k1", typ: "JWT", ...header });
  const body = enc({
    aud: [AUD], iss: `https://${TEAM}`, iat: now, exp: now + 3600, type: "app",
    email: "hamid@tizcat.com", ...claims,
  });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${toBase64Url(new Uint8Array(sig))}`;
}

// --- The two Workers, wired as on Cloudflare ------------------------------
const PEPPER = "p".repeat(48);
const calls = { forget: [], wipe: [] };
const db = new D1();
const syncFake = {
  async wipe(id) { calls.wipe.push(id); return { ok: true }; },
  async summary() { return { collections: [{ name: "bookmarks", version: 3, size: 2048, updatedAt: Date.now() }] }; },
};
const accountEnv = {
  DB: db,
  PASSWORD_PEPPER: PEPPER,
  CONFIG: { async get() { return { features: { turnstile: false, email: false, signup: true } }; } },
  REWARDS: { async forget(id) { calls.forget.push(id); return { forgotten: true }; } },
  SYNC: syncFake,
};
const account = new AccountService({}, accountEnv);
const env = {
  DB: db, ACCOUNT: account, SYNC: syncFake,
  ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, STAFF: "hamid@tizcat.com, ramona@tizcat.com",
};

async function asStaff(path, { method = "GET", form, origin = "https://admin.tizcat.com", tok } = {}) {
  const headers = { "cf-access-jwt-assertion": tok ?? (await token()) };
  if (origin) headers.origin = origin;
  let body;
  if (form) {
    body = new URLSearchParams(form).toString();
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  return admin.fetch(new Request(`https://admin.tizcat.com${path}`, { method, headers, body }), env);
}

// People: a confirmed account with a password, sessions and browsers; one
// waiting for confirmation; one whose email would be a formula in a sheet.
const now = Date.now();
const PASSWORD = "correct horse battery staple";
const alice = { id: "u_alice0000001", email: "alice@example.com" };
const keys = await accountKeys(PASSWORD, alice.email);
const salt = randomToken(16);
db.db.prepare("INSERT INTO users (id, email, salt, verifier, kdf, vault_key, email_verified, created_at, updated_at, verified_at) VALUES (?, ?, ?, ?, 'k', 'VAULTKEYSECRET', 1, ?, ?, ?)")
  .run(alice.id, alice.email, salt, await verifierFor(PEPPER, salt, keys.authKey), now - 3 * 86400_000, now, now - 3 * 86400_000);
db.db.prepare("INSERT INTO users (id, email, salt, verifier, kdf, email_verified, created_at, updated_at) VALUES (?, ?, 'SALTSECRET', 'VERIFIERSECRET', 'k', 0, ?, ?)")
  .run("u_bob00000001", "bob_100%@example.com", now - 86400_000, now);
db.db.prepare("INSERT INTO users (id, email, salt, verifier, kdf, email_verified, created_at, updated_at) VALUES (?, ?, 's', 'v', 'k', 1, ?, ?)")
  .run("u_carol000001", "=cmd@example.com", now - 40 * 86400_000, now);
db.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('h1', ?, ?, ?)").run(alice.id, now - 3600_000, now + 86400_000);
db.db.prepare("INSERT INTO known_browsers (token_hash, user_id, created_at, expires_at) VALUES ('k1', ?, ?, ?)").run(alice.id, now - 3600_000, now + 86400_000);
db.db.prepare("INSERT INTO devices (id, token_hash, user_id, name, created_at, last_seen_at) VALUES ('d_one000000001', 't1', ?, '<b>Laptop</b>', ?, ?)").run(alice.id, now - 86400_000, now - 600_000);

// --- Access -------------------------------------------------------------
test("access: a staff token passes; everything else is refused", async () => {
  const req = async (tok, e = env) => staffFor(new Request("https://admin.tizcat.com/", {
    headers: tok === null ? {} : { "cf-access-jwt-assertion": tok } }), e);
  assert.deepEqual(await req(await token()), { email: "hamid@tizcat.com" });
  assert.deepEqual(await req(await token({ email: "Ramona@TizCat.com" })), { email: "ramona@tizcat.com" });
  const refused = {
    "no token": await req(null),
    "outsider": await req(await token({ email: "someone@gmail.com" })),
    "no email (service token)": await req(await token({ email: undefined, common_name: "x.access" })),
    "other application": await req(await token({ aud: ["b".repeat(64)] })),
    "other team": await req(await token({ iss: "https://evil.cloudflareaccess.com" })),
    "expired": await req(await token({ exp: Math.floor(Date.now() / 1000) - 120 })),
    "not yet valid": await req(await token({ nbf: Math.floor(Date.now() / 1000) + 600 })),
    "other key": await req(await token({}, { key: other.privateKey })),
    "unsigned": await req(`${enc({ alg: "none", kid: "k1" })}.${enc({ aud: [AUD], email: "hamid@tizcat.com" })}.`),
    "edited after signing": await req((await token()).replace(/\.([^.]+)\./, (_, p) => `.${enc({ ...JSON.parse(Buffer.from(p, "base64url")), email: "hamid@tizcat.com", exp: 9e9 })}.`)),
    "unknown key id": await req(await token({}, { header: { kid: "k9" } })),
    "no audience set": await req(await token(), { ...env, ACCESS_AUD: "" }),
  };
  for (const [name, r] of Object.entries(refused)) {
    assert.ok(!r.email && r.fail, `${name} must be refused (${JSON.stringify(r)})`);
  }
  assert.ok(keyFetches <= 2, `keys are cached (fetched ${keyFetches} times)`);
});

test("admin: refuses anyone without a staff token, and other hosts", async () => {
  let r = await admin.fetch(new Request("https://admin.tizcat.com/"), env);
  assert.equal(r.status, 403);
  assert.equal(await r.text(), "This page is for TizCat staff.");
  r = await asStaff("/", { tok: await token({ email: "outsider@example.com" }) });
  assert.equal(r.status, 403);
  r = await admin.fetch(new Request("https://admin-tizcat.workers.dev/", { headers: { "cf-access-jwt-assertion": await token() } }), env);
  assert.equal(r.status, 404);
});

test("admin: overview numbers, security headers, nothing secret", async () => {
  const r = await asStaff("/");
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.match(r.headers.get("x-robots-tag"), /noindex/);
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(html, /<div class="n"><a href="\/users">3<\/a><\/div><div class="l">accounts/);
  assert.match(html, /<div class="n">1<\/div><div class="l">active in the last 7 days/);
  assert.match(html, /linked TizCat browsers, on 1 account/);
  assert.match(html, /<svg class="chart"/);
  assert.doesNotMatch(html, /<script/i);
  for (const secret of ["VERIFIERSECRET", "SALTSECRET", "VAULTKEYSECRET"]) {
    assert.ok(!html.includes(secret));
  }
});

test("admin: the accounts list searches, filters and sorts", async () => {
  let html = await (await asStaff("/users")).text();
  assert.ok(html.includes("alice@example.com") && html.includes("bob_100%@example.com"));
  assert.match(html, /3 accounts/);
  html = await (await asStaff("/users?q=100%25")).text();
  assert.ok(html.includes("bob_100%@example.com") && !html.includes("alice@example.com"), "% is searched as itself");
  html = await (await asStaff("/users?q=_")).text();
  assert.ok(html.includes("bob_100%") && !html.includes("alice@"), "_ is searched as itself");
  html = await (await asStaff("/users?status=waiting")).text();
  assert.ok(html.includes("bob_100%") && !html.includes("alice@"));
  html = await (await asStaff("/users?joined=30")).text();
  assert.ok(!html.includes("=cmd@example.com"), "joined in the last 30 days");
  html = await (await asStaff("/users?sort=email")).text();
  assert.ok(html.indexOf("=cmd@") < html.indexOf("alice@"));
  html = await (await asStaff(`/users?q=${alice.id}`)).text();
  assert.ok(html.includes("alice@example.com") && html.includes("1 account"));
  assert.deepEqual(listFilters(new URL("https://x/?status=evil&sort=1;DROP&joined=5&page=-3")),
    { q: "", status: "all", joined: "all", sort: "newest", page: 1 });
});

test("admin: one account's page shows browsers, sessions and sync sizes, escaped", async () => {
  const html = await (await asStaff(`/users/${alice.id}`)).text();
  assert.ok(html.includes("&lt;b&gt;Laptop&lt;/b&gt;") && !html.includes("<b>Laptop</b>"));
  assert.match(html, /1 session; 1 remembered browser/);
  assert.match(html, /bookmarks<\/td><td>2\.0 KB/);
  assert.ok(!html.includes("VAULTKEYSECRET"));
  assert.ok(!html.includes('action="/users/u_alice0000001/resend"'), "no resend for a confirmed account");
  const missing = await (await asStaff("/users/u_nobody000001")).text();
  assert.match(missing, /No such account/);
});

test("admin: forms only from the page itself", async () => {
  let r = await asStaff(`/users/${alice.id}/signout`, { method: "POST", form: {}, origin: "https://evil.example" });
  assert.equal(r.status, 403);
  r = await asStaff(`/users/${alice.id}/signout`, { method: "POST", form: {}, origin: null });
  assert.equal(r.status, 403);
  assert.ok(db.row("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", alice.id).n === 1, "nothing changed");
});

async function login() {
  return account.fetch(new Request("https://account.tizcat.com/v1/account/login", {
    method: "POST",
    headers: { origin: "https://account.tizcat.com", "content-type": "application/json" },
    body: JSON.stringify({ email: alice.email, authKey: keys.authKey }),
  }));
}

test("suspend: signs out everywhere and stops log-in; lifting it lets the person back", async () => {
  assert.equal((await login()).status, 200, "logs in before");
  let r = await asStaff(`/users/${alice.id}/suspend`, { method: "POST", form: {} });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), `/users/${alice.id}?done=suspend`);
  assert.ok(db.row("SELECT suspended_at FROM users WHERE id = ?", alice.id).suspended_at > 0);
  assert.equal(db.row("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", alice.id).n, 0);
  assert.equal(db.row("SELECT COUNT(*) AS n FROM known_browsers WHERE user_id = ?", alice.id).n, 0);
  assert.equal(db.row("SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND revoked_at IS NULL", alice.id).n, 0);
  const refused = await login();
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error.code, "suspended");
  const logRow = db.row("SELECT staff, action, user_email, detail FROM admin_actions WHERE action = 'suspend'");
  assert.equal(logRow.staff, "hamid@tizcat.com");
  assert.match(logRow.detail, /ended 2 sessions, forgot 2 remembered browsers, signed out 1 TizCat browser/);
  const html = await (await asStaff(`/users/${alice.id}?done=suspend`)).text();
  assert.match(html, /Suspended, and signed out everywhere/);
  assert.match(html, /<span class="tag bad">Suspended<\/span>/);

  r = await asStaff(`/users/${alice.id}/unsuspend`, { method: "POST", form: {}, tok: await token({ email: "ramona@tizcat.com" }) });
  assert.equal(r.status, 303);
  assert.equal(db.row("SELECT suspended_at FROM users WHERE id = ?", alice.id).suspended_at, null);
  assert.equal((await login()).status, 200, "logs in again");
  assert.equal(db.row("SELECT staff FROM admin_actions WHERE action = 'unsuspend'").staff, "ramona@tizcat.com");
});

test("resend: refused for a confirmed account; a failed send is recorded", async () => {
  let r = await asStaff(`/users/${alice.id}/resend`, { method: "POST", form: {} });
  assert.equal(r.headers.get("location"), `/users/${alice.id}?done=failed`);
  assert.match(db.row("SELECT detail FROM admin_actions WHERE action = 'resend' ORDER BY at DESC LIMIT 1").detail,
    /not done: This account is already confirmed/);
  r = await asStaff("/users/u_bob00000001/resend", { method: "POST", form: {} });
  assert.equal(r.headers.get("location"), "/users/u_bob00000001?done=failed");
  assert.match(db.row("SELECT detail FROM admin_actions WHERE user_id = 'u_bob00000001'").detail,
    /not done: The email was not sent \(email is switched off\)/);
  assert.equal(db.row("SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = 'u_bob00000001' AND kind = 'verify'").n, 1,
    "a link was made (and would be sent with email on)");
});

test("csv: the list as a file, safe in a spreadsheet, and recorded", async () => {
  const r = await asStaff("/users.csv?status=confirmed");
  assert.match(r.headers.get("content-type"), /text\/csv/);
  assert.match(r.headers.get("content-disposition"), /attachment; filename="tizcat-accounts-\d{4}-\d\d-\d\d\.csv"/);
  const csv = await r.text();
  assert.ok(csv.includes('"\'=cmd@example.com"'), "a leading = is defused");
  assert.ok(!csv.includes("bob_100%"), "the filter applies");
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.match(db.row("SELECT detail FROM admin_actions WHERE action = 'export'").detail, /2 accounts \(status=confirmed\)/);
});

test("delete: needs the email typed; then everything goes, the record stays", async () => {
  let r = await asStaff(`/users/${alice.id}/delete`, { method: "POST", form: { confirm: "wrong@example.com" } });
  assert.equal(r.headers.get("location"), `/users/${alice.id}?done=confirm`);
  assert.ok(db.row("SELECT id FROM users WHERE id = ?", alice.id));
  r = await asStaff(`/users/${alice.id}/delete`, { method: "POST", form: { confirm: " Alice@Example.com " } });
  assert.equal(r.headers.get("location"), "/users?done=deleted");
  assert.equal(db.row("SELECT id FROM users WHERE id = ?", alice.id), null);
  assert.equal(db.row("SELECT COUNT(*) AS n FROM devices WHERE user_id = ?", alice.id).n, 0);
  assert.deepEqual(calls.forget, [alice.id]);
  assert.deepEqual(calls.wipe, [alice.id]);
  const kept = db.row("SELECT user_email FROM admin_actions WHERE action = 'delete'");
  assert.equal(kept.user_email, alice.email);
  const log = await (await asStaff("/log")).text();
  assert.match(log, /Deleted the account/);
  assert.ok(log.includes("alice@example.com") && !log.includes(`href="/users/${alice.id}"`), "no link to a deleted account");
  assert.deepEqual(await account.adminDelete("u_alice0000001"), { ok: false, reason: "There is no such account." });
  assert.deepEqual(await account.adminSignOut("not-an-id"), { ok: false, reason: "There is no such account." });
});
