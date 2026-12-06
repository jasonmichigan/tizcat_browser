// Sign in with Google, Microsoft, GitHub, LinkedIn and Facebook: OAuth 2.0
// (with PKCE for the first three; LinkedIn and Facebook do not take it for web
// apps, and the client secret and the state cookie protect those), and OpenID
// Connect for Google and Microsoft.
//
//   GET /oauth/<provider>/start      sends the browser to the provider
//   GET /oauth/<provider>/callback   the provider sends it back here
//
// The return addresses are the ones registered with each provider
// (visuals\emails_1.docx, Parts 11 and 12): https://account.tizcat.com/oauth/
// <google|microsoft|github|linkedin|facebook>/callback, exactly.
//
// A sign-in in progress lives in a short cookie on this browser
// (__Host-tz_oauth, 10 minutes, signed with a key from PASSWORD_PEPPER): the
// state that must come back, the PKCE verifier and the OpenID nonce. So a
// provider's answer is used only by the browser that asked for it, and
// nothing is written to the database until it is.
//
// The ID token arrives straight from the provider's token address over
// HTTPS, in exchange for the code and the client secret, so its claims are
// checked (audience, issuer, expiry, nonce) without checking its signature,
// as OpenID Connect allows for tokens received that way.
//
// Whether the provider vouches for the email address decides what a first
// sign-in may do (index.js, signInWith): Google says so in email_verified;
// GitHub in the verified primary address; LinkedIn in email_verified;
// Microsoft for personal accounts (Outlook, Hotmail), and for work and school
// accounts only when it adds xms_edov (the address's domain is verified by
// its organization), as Microsoft advises against the "nOAuth" takeover.
// Facebook never says, so it cannot open or join an account by email: it is
// added from the account page, and then signs in to that account.
import { fromBase64Url, hmacSha256, randomToken, sameBytes, toBase64Url } from "../../shared/crypto.js";
import { normalizeEmail, validEmail } from "../../shared/password.js";

export const ORIGIN = "https://account.tizcat.com";
export const STATE_COOKIE = "__Host-tz_oauth";
const STATE_MINUTES = 10;
// Microsoft's tenant for personal accounts (Outlook.com, Hotmail, Live).
export const MS_PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const AGENT = "TizCat-Account/1.0";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const PROVIDERS = {
  google: {
    name: "Google",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
    oidc: true,
    pkce: true,
    extra: { prompt: "select_account" },
    idName: "GOOGLE_CLIENT_ID",
    secretName: "GOOGLE_CLIENT_SECRET",
  },
  microsoft: {
    name: "Microsoft",
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "openid email profile",
    oidc: true,
    pkce: true,
    extra: { prompt: "select_account", response_mode: "query" },
    idName: "MICROSOFT_CLIENT_ID",
    secretName: "MICROSOFT_CLIENT_SECRET",
  },
  github: {
    name: "GitHub",
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    scope: "read:user user:email",
    oidc: false,
    pkce: true,
    extra: {},
    idName: "GITHUB_CLIENT_ID",
    secretName: "GITHUB_CLIENT_SECRET",
  },
  linkedin: {
    name: "LinkedIn",
    authorize: "https://www.linkedin.com/oauth/v2/authorization",
    token: "https://www.linkedin.com/oauth/v2/accessToken",
    scope: "openid profile email",
    oidc: false,
    pkce: false,
    extra: {},
    idName: "LINKEDIN_CLIENT_ID",
    secretName: "LINKEDIN_CLIENT_SECRET",
  },
  facebook: {
    name: "Facebook",
    // Without a version in the address, Facebook uses the app's own Graph API
    // version (App settings, Advanced), so no address here goes out of date.
    authorize: "https://www.facebook.com/dialog/oauth",
    token: "https://graph.facebook.com/oauth/access_token",
    scope: "email,public_profile",
    oidc: false,
    pkce: false,
    extra: {},
    idName: "FACEBOOK_APP_ID",
    secretName: "FACEBOOK_APP_SECRET",
  },
};

export function providerName(provider) {
  return PROVIDERS[provider] ? PROVIDERS[provider].name : provider;
}

// The providers whose ID and secret are set on this Worker.
export function enabledProviders(env) {
  return Object.keys(PROVIDERS).filter((p) => !!(env[PROVIDERS[p].idName] && env[PROVIDERS[p].secretName]));
}

export function callbackUrl(provider) {
  return `${ORIGIN}/oauth/${provider}/callback`;
}

// --- The cookie that carries a sign-in in progress -------------------------

async function stateKey(pepper) {
  return hmacSha256(pepper, encoder.encode("tizcat oauth state v1"));
}

export async function sealState(pepper, data) {
  const body = toBase64Url(encoder.encode(JSON.stringify(data)));
  const mac = toBase64Url(await hmacSha256(await stateKey(pepper), encoder.encode(body)));
  return `${body}.${mac}`;
}

// The data, or null if the text was not sealed here (or was changed).
export async function openState(pepper, text) {
  if (typeof text !== "string" || text.length > 2048 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(text)) {
    return null;
  }
  const [body, mac] = text.split(".");
  const want = await hmacSha256(await stateKey(pepper), encoder.encode(body));
  if (!sameBytes(fromBase64Url(mac), want)) {
    return null;
  }
  try {
    const data = JSON.parse(decoder.decode(fromBase64Url(body)));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function clearStateCookie() {
  return `${STATE_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// --- Start ---------------------------------------------------------------

// Where to send the browser, and the cookie that remembers this sign-in.
// purpose: "signin" (log in, or make an account) or "link" (add this
// provider to the logged-in account `userId`). then: what the page does
// after ("sync", "delete") or null.
export async function beginSignIn(env, pepper, provider, { purpose, userId = null, then = null }) {
  const p = PROVIDERS[provider];
  const state = randomToken(24);
  const verifier = randomToken(48);
  const nonce = randomToken(16);
  const challenge = toBase64Url(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
  const params = new URLSearchParams({
    client_id: env[p.idName],
    redirect_uri: callbackUrl(provider),
    response_type: "code",
    scope: p.scope,
    state,
    ...(p.pkce ? { code_challenge: challenge, code_challenge_method: "S256" } : {}),
    ...(p.oidc ? { nonce } : {}),
    ...p.extra,
  });
  const sealed = await sealState(pepper, {
    p: provider, s: state, v: verifier, n: nonce, k: purpose, u: userId, t: then,
    e: Date.now() + STATE_MINUTES * 60_000,
  });
  return {
    location: `${p.authorize}?${params}`,
    cookie: `${STATE_COOKIE}=${sealed}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${STATE_MINUTES * 60}`,
  };
}

// --- Back from the provider -----------------------------------------------

// {flow, profile} once the provider's answer checks out, else {fail: code}
// (a code the page turns into words: expired, cancelled, provider).
// profile: {subject, email, emailVerified, name}.
export async function finishSignIn(env, pepper, provider, url, cookieValue) {
  const flow = await openState(pepper, cookieValue);
  const state = url.searchParams.get("state") || "";
  if (!flow || flow.p !== provider || !(flow.e > Date.now()) || typeof flow.s !== "string"
      || !sameBytes(encoder.encode(state), encoder.encode(flow.s))) {
    return { fail: "expired" };
  }
  const problem = url.searchParams.get("error");
  if (problem) {
    return { fail: problem === "access_denied" ? "cancelled" : "provider" };
  }
  const code = url.searchParams.get("code") || "";
  if (!code || code.length > 4096) {
    return { fail: "provider" };
  }
  const tokens = await exchange(env, provider, code, flow.v);
  if (!tokens) {
    return { fail: "provider" };
  }
  const profile = PROVIDERS[provider].oidc ? idTokenProfile(env, provider, tokens.id_token, flow.n)
    : provider === "github" ? await githubProfile(tokens.access_token)
      : provider === "linkedin" ? await linkedinProfile(tokens.access_token)
        : await facebookProfile(env, tokens.access_token);
  return profile ? { flow, profile } : { fail: "provider" };
}

async function exchange(env, provider, code, verifier) {
  const p = PROVIDERS[provider];
  const form = new URLSearchParams({
    client_id: env[p.idName],
    client_secret: env[p.secretName],
    code,
    redirect_uri: callbackUrl(provider),
    grant_type: "authorization_code",
    ...(p.pkce ? { code_verifier: verifier } : {}),
  });
  try {
    const answer = await fetch(p.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": AGENT },
      body: form,
    });
    const data = await answer.json().catch(() => null);
    if (!answer.ok || !data || data.error) {
      console.error("oauth token", provider, answer.status, data && data.error);
      return null;
    }
    return data;
  } catch (e) {
    console.error("oauth token", provider, e && e.message);
    return null;
  }
}

function claimsOf(idToken) {
  if (typeof idToken !== "string" || idToken.length > 16384) {
    return null;
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const claims = JSON.parse(decoder.decode(fromBase64Url(parts[1])));
    return claims && typeof claims === "object" ? claims : null;
  } catch {
    return null;
  }
}

const yes = (v) => v === true || v === "true" || v === 1 || v === "1";

function cleanEmail(value) {
  const email = normalizeEmail(typeof value === "string" ? value : "");
  return validEmail(email) ? email : null;
}

function cleanName(value) {
  return typeof value === "string" ? value.trim().slice(0, 100) : "";
}

export function idTokenProfile(env, provider, idToken, nonce) {
  const c = claimsOf(idToken);
  if (!c) {
    return null;
  }
  const audiences = Array.isArray(c.aud) ? c.aud : [c.aud];
  const now = Date.now() / 1000;
  if (!audiences.includes(env[PROVIDERS[provider].idName]) || typeof c.exp !== "number" || c.exp + 60 < now
      || typeof nonce !== "string" || c.nonce !== nonce
      || typeof c.sub !== "string" || !c.sub || c.sub.length > 255) {
    return null;
  }
  if (provider === "google") {
    if (c.iss !== "https://accounts.google.com" && c.iss !== "accounts.google.com") {
      return null;
    }
    const email = cleanEmail(c.email);
    return { subject: c.sub, email, emailVerified: !!email && yes(c.email_verified), name: cleanName(c.name) };
  }
  if (provider === "microsoft") {
    if (typeof c.tid !== "string" || c.iss !== `https://login.microsoftonline.com/${c.tid}/v2.0`) {
      return null;
    }
    const personal = c.tid === MS_PERSONAL_TENANT;
    const email = cleanEmail(c.email) || (personal ? cleanEmail(c.preferred_username) : null);
    return {
      subject: c.sub,
      email,
      emailVerified: !!email && (personal || yes(c.xms_edov)),
      name: cleanName(c.name),
    };
  }
  return null;
}

// LinkedIn's OpenID Connect profile (Sign In with LinkedIn using OpenID
// Connect), read with the access token.
async function linkedinProfile(accessToken) {
  if (typeof accessToken !== "string" || !accessToken) {
    return null;
  }
  try {
    const answer = await fetch("https://api.linkedin.com/v2/userinfo", {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", "user-agent": AGENT },
    });
    if (!answer.ok) {
      console.error("oauth linkedin userinfo", answer.status);
      return null;
    }
    const c = await answer.json();
    if (!c || typeof c.sub !== "string" || !c.sub || c.sub.length > 255) {
      return null;
    }
    const email = cleanEmail(c.email);
    return { subject: c.sub, email, emailVerified: !!email && yes(c.email_verified), name: cleanName(c.name) };
  } catch (e) {
    console.error("oauth linkedin", e && e.message);
    return null;
  }
}

// Facebook's Graph API, with the appsecret_proof Facebook asks servers to
// send (so a stolen access token is no use without the app secret). Facebook
// does not say whether the address is confirmed: never vouched for.
async function facebookProfile(env, accessToken) {
  if (typeof accessToken !== "string" || !accessToken) {
    return null;
  }
  const proof = [...await hmacSha256(env[PROVIDERS.facebook.secretName], encoder.encode(accessToken))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const query = new URLSearchParams({ fields: "id,name,email", access_token: accessToken, appsecret_proof: proof });
  try {
    const answer = await fetch(`https://graph.facebook.com/me?${query}`, {
      headers: { accept: "application/json", "user-agent": AGENT },
    });
    if (!answer.ok) {
      console.error("oauth facebook me", answer.status);
      return null;
    }
    const me = await answer.json();
    if (!me || typeof me.id !== "string" || !/^[0-9]{1,30}$/.test(me.id)) {
      return null;
    }
    return { subject: me.id, email: cleanEmail(me.email), emailVerified: false, name: cleanName(me.name) };
  } catch (e) {
    console.error("oauth facebook", e && e.message);
    return null;
  }
}

async function githubProfile(accessToken) {
  if (typeof accessToken !== "string" || !accessToken) {
    return null;
  }
  const headers = {
    authorization: `Bearer ${accessToken}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": AGENT,
  };
  try {
    const [userAnswer, emailAnswer] = await Promise.all([
      fetch("https://api.github.com/user", { headers }),
      fetch("https://api.github.com/user/emails", { headers }),
    ]);
    if (!userAnswer.ok) {
      console.error("oauth github user", userAnswer.status);
      return null;
    }
    const user = await userAnswer.json();
    const emails = emailAnswer.ok ? await emailAnswer.json() : [];
    if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) {
      return null;
    }
    // The primary address, if GitHub has confirmed it (never the private
    // noreply one, which is no inbox).
    const primary = Array.isArray(emails)
      ? emails.find((m) => m && m.primary === true && m.verified === true && typeof m.email === "string"
        && !m.email.toLowerCase().endsWith("@users.noreply.github.com"))
      : null;
    const email = primary ? cleanEmail(primary.email) : null;
    return { subject: String(user.id), email, emailVerified: !!email, name: cleanName(user.name || user.login) };
  } catch (e) {
    console.error("oauth github", e && e.message);
    return null;
  }
}
