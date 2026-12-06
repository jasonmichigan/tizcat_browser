// tizcat-account: TizCat accounts, like Brave's and Firefox's account sites.
//
// Website (account.tizcat.com): the page in ..\site (log in, create an
// account, confirm the email, forgot password, the account page), served
// with strict security headers.
// API (/v1/account/..., on this site and through api.tizcat.com):
//   GET    /v1/account/checks               the page's bot check: Turnstile's site key (null when off)
//                                            and whether this browser is remembered
//   POST   /v1/account/signup               {email, authKey, vaultKey} -> a confirmation email
//   POST   /v1/account/verify-email         {token}  the link in that email activates the account
//   POST   /v1/account/resend-verification  {email}
//   POST   /v1/account/login                {email, authKey} -> session cookie + the locked sync key
//   POST   /v1/account/logout
//   POST   /v1/account/forgot-password      {email} -> a reset email
//   POST   /v1/account/reset-password       {token, authKey, vaultKey}
//   POST   /v1/account/change-password      {authKey, newAuthKey, vaultKey} (session)
//   POST   /v1/account/unlock               {authKey} -> the locked sync key (session); the
//                                            password's key, or the sync passphrase's for an
//                                            account with no password
//   POST   /v1/account/sync-passphrase      {authKey, vaultKey, replace?}: an account with no
//                                            password locks its sync key with a passphrase (session)
//   GET    /v1/account/methods              its ways to sign in: password, providers (session)
//   DELETE /v1/account/methods/<provider>   remove one, never the last (session)
//   GET    /v1/account/me                   session cookie or device token
//   DELETE /v1/account/me                   {authKey}, or {email} for an account with no password
//                                            signed in the last 10 minutes: deletes it (session)
//   GET    /v1/account/devices              the TizCat browsers signed in (session)
//   POST   /v1/account/devices              {name} -> a device token (session)
//   DELETE /v1/account/devices/<id>         sign one out (session, or that device)
//   GET    /v1/account/sync                 what is synced, by kind (session)
//   POST   /v1/account/sync/clear           delete the synced copy (session)
// Every answer is {ok: true, ...} or {ok: false, error: {code, message}}.
// Sign in with Google, Microsoft, GitHub, LinkedIn or Facebook (oauth.js): GET /oauth/<provider>/
// start and /callback, which end on the page with #oauth=<what happened>.
// Passwords never arrive here: only keys made from them in the page
// (shared\password.js). Synced data is locked with a key the server never
// sees (shared\vault.js).
//
// RPC for the other servers (service binding only, never the internet):
//   resolveDevice(token) -> {deviceId, accountId} or null;  health()
//   For the admin page (tizcat-admin), which records who asked:
//   adminResend(userId), adminSignOut(userId), adminSuspend(userId, on),
//   adminDelete(userId) -> {ok, ...} or {ok: false, reason}
import { WorkerEntrypoint } from "cloudflare:workers";
import { liveConfig } from "../../shared/config.js";
import { randomToken, sha256, fromBase64Url, sameBytes } from "../../shared/crypto.js";
import { passwordChangedEmail, resetEmail, verifyEmail } from "../../shared/emails.js";
import { csp, error, httpsRedirect, json, readJson, secure } from "../../shared/http.js";
import { sendMail } from "../../shared/mailer.js";
import { KDF, normalizeEmail, validEmail, verifierFor } from "../../shared/password.js";
import { check } from "../../shared/validate.js";
import {
  PROVIDERS, STATE_COOKIE, beginSignIn, clearStateCookie, enabledProviders, finishSignIn, providerName,
} from "./oauth.js";

export const VERSION = "0.3.0";
const ORIGIN = "https://account.tizcat.com";
const COOKIE = "__Host-tz_session";
const SESSION_DAYS = 30;
// A browser that logged in to an account is remembered for 90 days (renewed
// at each log-in): its later log-ins to that account skip the bot check.
const KNOWN_COOKIE = "__Host-tz_known";
const KNOWN_DAYS = 90;
const VERIFY_HOURS = 48;
const RESET_MINUTES = 60;
const LINKS_PER_HOUR = 5;           // emails of one kind to one account
// Addresses for automated tests: no mail is ever sent to them; with the
// TEST_SECRET header, the link's token comes back in the answer instead.
const TEST_DOMAIN = "@test.tizcat.com";
// The pages: their own scripts only, and Turnstile's once it is switched on.
const PAGE_POLICY = csp({
  scripts: ["https://challenges.cloudflare.com"],
  frames: ["https://challenges.cloudflare.com"],
});

export default class AccountService extends WorkerEntrypoint {
  async fetch(request) {
    const redirect = httpsRedirect(request);
    if (redirect) {
      return redirect;
    }
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v1/account")) {
      try {
        return await api(request, url, this.env);
      } catch (e) {
        console.error("account api", e && e.stack ? e.stack : e);
        return error(500, "server_error", "Something went wrong. Please try again.");
      }
    }
    const oauth = url.pathname.match(/^\/oauth\/(google|microsoft|github|linkedin|facebook)\/(start|callback)$/);
    if (oauth) {
      if (request.method !== "GET") {
        return error(405, "method", "Use GET.");
      }
      try {
        return await (oauth[2] === "start"
          ? oauthStart(request, url, this.env, oauth[1])
          : oauthCallback(request, url, this.env, oauth[1]));
      } catch (e) {
        console.error("oauth", e && e.stack ? e.stack : e);
        return goTo(`/#oauth=failed&p=${oauth[1]}`, [clearStateCookie()]);
      }
    }
    if (url.pathname === "/health") {
      return json(await this.health());
    }
    // Pages and their files.
    const page = await this.env.ASSETS.fetch(request);
    return secure(page, PAGE_POLICY);
  }

  // Which account a TizCat browser's device token belongs to.
  async resolveDevice(token) {
    return deviceFor(this.env, token);
  }

  async health() {
    let db = false;
    try {
      db = !!(await this.env.DB.prepare("SELECT 1 AS ok").first());
    } catch {
      db = false;
    }
    return { part: "account", version: VERSION, ok: db, db };
  }

  // --- For the admin page. The email work stays here, in one place.

  // A new confirmation link for an account that is not confirmed yet.
  async adminResend(userId) {
    const user = await adminUser(this.env, userId, ", salt, verifier, kdf, vault_key");
    if (!user) {
      return { ok: false, reason: "There is no such account." };
    }
    if (user.email_verified) {
      return { ok: false, reason: "This account is already confirmed." };
    }
    if (await tooManyLinks(this.env, user.id, "verify")) {
      return { ok: false, reason: `${LINKS_PER_HOUR} links were sent in the last hour. Try again later.` };
    }
    const token = await newEmailToken(this.env, user.id, "verify", VERIFY_HOURS * 3600_000, user);
    const sent = await deliver(null, this.env, await liveConfig(this.env), user.email, "verify", token);
    return sent.ok ? { ok: true } : { ok: false, reason: `The email was not sent (${sent.reason || "unknown"}).` };
  }

  // Ends every website session, forgets remembered browsers and signs out
  // every linked TizCat browser.
  async adminSignOut(userId) {
    if (!(await adminUser(this.env, userId))) {
      return { ok: false, reason: "There is no such account." };
    }
    return { ok: true, ...(await signOutEverywhere(this.env, userId)) };
  }

  // Suspended: cannot log in, and is signed out everywhere. Lifting it lets
  // the person log in again.
  async adminSuspend(userId, on) {
    if (!(await adminUser(this.env, userId))) {
      return { ok: false, reason: "There is no such account." };
    }
    const now = Date.now();
    const changed = await this.env.DB.prepare(on
      ? "UPDATE users SET suspended_at = ?2, updated_at = ?2 WHERE id = ?1 AND suspended_at IS NULL"
      : "UPDATE users SET suspended_at = NULL, updated_at = ?2 WHERE id = ?1 AND suspended_at IS NOT NULL",
    ).bind(userId, now).run();
    const out = on ? await signOutEverywhere(this.env, userId) : {};
    return { ok: true, changed: changed.meta.changes > 0, ...out };
  }

  // Deletes the account as the person's own "Delete account" does.
  async adminDelete(userId) {
    if (!(await adminUser(this.env, userId))) {
      return { ok: false, reason: "There is no such account." };
    }
    await removeAccount(this.env, userId);
    return { ok: true };
  }
}

async function adminUser(env, userId, extra = "") {
  if (typeof userId !== "string" || !/^u_[A-Za-z0-9_-]{8,40}$/.test(userId)) {
    return null;
  }
  return env.DB.prepare(`SELECT id, email, email_verified${extra} FROM users WHERE id = ?1`).bind(userId).first();
}

async function signOutEverywhere(env, userId) {
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
    env.DB.prepare("DELETE FROM known_browsers WHERE user_id = ?1").bind(userId),
    env.DB.prepare("UPDATE devices SET revoked_at = ?2 WHERE user_id = ?1 AND revoked_at IS NULL")
      .bind(userId, Date.now()),
  ]);
  return {
    sessions: results[0].meta.changes,
    browsers: results[1].meta.changes,
    devices: results[2].meta.changes,
  };
}

// Rewards points and synced data first: if either fails, the account is
// still there to try again, rather than data left with no account.
async function removeAccount(env, userId) {
  await env.REWARDS.forget(userId);
  await env.SYNC.wipe(userId);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1").bind(userId),
    env.DB.prepare("DELETE FROM devices WHERE user_id = ?1").bind(userId),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
    env.DB.prepare("DELETE FROM known_browsers WHERE user_id = ?1").bind(userId),
    env.DB.prepare("DELETE FROM identities WHERE user_id = ?1").bind(userId),
    env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
  ]);
}

const ROUTES = {
  "GET /v1/account/checks": pageChecks,
  "POST /v1/account/signup": signup,
  "POST /v1/account/verify-email": verifyAddress,
  "POST /v1/account/resend-verification": resendVerification,
  "POST /v1/account/login": login,
  "POST /v1/account/logout": logout,
  "POST /v1/account/forgot-password": forgotPassword,
  "POST /v1/account/reset-password": resetPassword,
  "POST /v1/account/change-password": changePassword,
  "POST /v1/account/unlock": unlock,
  "POST /v1/account/sync-passphrase": setSyncPassphrase,
  "GET /v1/account/methods": listMethods,
  "GET /v1/account/me": me,
  "DELETE /v1/account/me": deleteAccount,
  "GET /v1/account/devices": listDevices,
  "POST /v1/account/devices": linkDevice,
  "GET /v1/account/sync": syncSummary,
  "POST /v1/account/sync/clear": syncClear,
};

async function api(request, url, env) {
  const path = url.pathname.replace(/\/+$/, "");
  const config = await liveConfig(env);
  const handler = ROUTES[`${request.method} ${path}`];
  if (handler) {
    return handler(request, env, config);
  }
  const unlink = path.match(/^\/v1\/account\/devices\/(d_[A-Za-z0-9_-]{8,40})$/);
  if (unlink && request.method === "DELETE") {
    return unlinkDevice(request, env, unlink[1]);
  }
  const method = path.match(/^\/v1\/account\/methods\/([a-z]{2,20})$/);
  if (method && request.method === "DELETE" && PROVIDERS[method[1]]) {
    return removeMethod(request, env, method[1]);
  }
  return error(404, "not_found", "No such account call.");
}

// Reads and checks a body for a page-only call; answers {body} or {fail}.
async function pageBody(request, env, config, contract, where) {
  if (!sameOrigin(request)) {
    return { fail: error(403, "bad_origin", `${where} on account.tizcat.com.`) };
  }
  const body = await readJson(request);
  const reason = check(contract, body);
  if (reason) {
    return { fail: error(400, "bad_request", reason) };
  }
  return { body };
}

// ---------------------------------------------------------------------------
// Sign up and confirm the email

async function signup(request, env, config) {
  if (!config.features.signup) {
    return error(403, "signup_closed", "New accounts are not open yet.");
  }
  const { body, fail } = await pageBody(request, env, config, "account.signup", "Create accounts");
  if (fail) {
    return fail;
  }
  if (!validEmail(body.email)) {
    return error(400, "bad_email", "That email address does not look right.");
  }
  if (!(await limited(env.EMAIL_LIMITER, request))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  if (!(await turnstileOk(env, config, body, request))) {
    return error(403, "bot_check", "Please complete the check and try again.");
  }
  const email = normalizeEmail(body.email);
  const now = Date.now();
  const salt = randomToken(16);
  const verifier = await verifierFor(pepper(env), salt, body.authKey);
  const existing = await env.DB.prepare("SELECT id, email_verified FROM users WHERE email = ?1")
    .bind(email).first();
  if (existing && existing.email_verified) {
    return error(409, "email_taken", "There is already an account with that email. Log in instead.");
  }
  let id = existing && existing.id;
  if (id) {
    // Not confirmed yet: this sign-up's password becomes the one to check
    // (earlier links still activate their own, see email_tokens).
    await env.DB.prepare(
      "UPDATE users SET salt = ?2, verifier = ?3, kdf = ?4, vault_key = ?5, updated_at = ?6 " +
      "WHERE id = ?1 AND email_verified = 0",
    ).bind(id, salt, verifier, KDF, body.vaultKey, now).run();
  } else {
    id = "u_" + randomToken(12);
    const inserted = await env.DB.prepare(
      "INSERT INTO users (id, email, salt, verifier, kdf, vault_key, email_verified, created_at, updated_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7) ON CONFLICT(email) DO NOTHING",
    ).bind(id, email, salt, verifier, KDF, body.vaultKey, now).run();
    if (!inserted.meta.changes) {
      return error(409, "email_taken", "There is already an account with that email. Log in instead.");
    }
  }
  if (await tooManyLinks(env, id, "verify")) {
    return error(429, "too_many", "We already sent several emails. Please check your inbox and spam folder, or try again in an hour.");
  }
  const token = await newEmailToken(env, id, "verify", VERIFY_HOURS * 3600_000,
    { salt, verifier, kdf: KDF, vault_key: body.vaultKey });
  const sent = await deliver(request, env, config, email, "verify", token);
  if (!sent.ok) {
    return error(503, "email_failed",
      "We could not send the confirmation email just now. Please try again in a few minutes.");
  }
  return json({ ok: true, pending: true, email, ...testPart(sent) }, 201);
}

async function verifyAddress(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.verify", "Confirm your email");
  if (fail) {
    return fail;
  }
  const now = Date.now();
  const link = await env.DB.prepare(
    "SELECT t.token_hash, t.user_id, t.salt, t.verifier, t.kdf, t.vault_key, u.email, u.email_verified " +
    "FROM email_tokens t JOIN users u ON u.id = t.user_id " +
    "WHERE t.token_hash = ?1 AND t.kind = 'verify' AND t.used_at IS NULL AND t.expires_at > ?2",
  ).bind(await sha256(body.token), now).first();
  if (!link) {
    return error(400, "bad_link",
      "This link has expired or was already used. If your account is not active yet, sign up again or ask for a new link.");
  }
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET salt = ?2, verifier = ?3, kdf = ?4, vault_key = ?5, email_verified = 1, " +
      "verified_at = ?6, updated_at = ?6 WHERE id = ?1 AND email_verified = 0",
    ).bind(link.user_id, link.salt, link.verifier, link.kdf, link.vault_key, now),
    env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1 AND kind = 'verify'").bind(link.user_id),
  ]);
  return json({ ok: true, email: link.email });
}

async function resendVerification(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.email", "Ask for a new link");
  if (fail) {
    return fail;
  }
  if (!(await limited(env.EMAIL_LIMITER, request))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  if (!(await turnstileOk(env, config, body, request))) {
    return error(403, "bot_check", "Please complete the check and try again.");
  }
  // The same answer whether or not there is such an account.
  const answer = { ok: true, message: "If that address has an account waiting to be confirmed, a new link is on its way." };
  const email = normalizeEmail(body.email);
  const user = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ?1 AND email_verified = 0").bind(email).first();
  if (!user || (await tooManyLinks(env, user.id, "verify"))) {
    return json(answer);
  }
  // The newest sign-up's password, as the account row holds it.
  const creds = await env.DB.prepare(
    "SELECT salt, verifier, kdf, vault_key FROM users WHERE id = ?1").bind(user.id).first();
  const token = await newEmailToken(env, user.id, "verify", VERIFY_HOURS * 3600_000, creds);
  const sent = await deliver(request, env, config, email, "verify", token);
  return json({ ...answer, ...testPart(sent) });
}

// ---------------------------------------------------------------------------
// Log in, log out

async function login(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.login", "Log in");
  if (fail) {
    return fail;
  }
  const email = normalizeEmail(body.email);
  if (!(await limited(env.LOGIN_LIMITER, request, email))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  const user = await env.DB.prepare(
    "SELECT id, email, salt, verifier, kdf, sync_verifier, email_verified, created_at, vault_key, suspended_at " +
    "FROM users WHERE email = ?1",
  ).bind(email).first();
  // A browser this account logged in from before skips the bot check.
  const remembered = !!user && (await rememberedFor(request, env)) === user.id;
  if (!remembered && !(await turnstileOk(env, config, body, request))) {
    return error(403, "bot_check", "Please complete the check and try again.");
  }
  if (!(await passwordMatches(env, user, body.authKey))) {
    return error(401, "wrong_login", "That email and password do not match an account.");
  }
  if (!user.email_verified) {
    return error(403, "not_verified",
      "Please confirm your email first: open the link we sent you when you signed up.");
  }
  // Only said to someone who knows the password.
  if (user.suspended_at) {
    return error(403, "suspended",
      "This account is suspended. To ask about it, write to hamid@tizcat.com or ramona@tizcat.com.");
  }
  const answer = await startSession(env, user, 200);
  answer.headers.append("set-cookie", await rememberBrowser(request, env, user.id));
  return answer;
}

async function startSession(env, user, status) {
  return json({ ok: true, account: accountView(user), vaultKey: user.vault_key || null }, status, {
    "set-cookie": await newSession(env, user.id),
  });
}

// A new website session for the account; answers its cookie.
async function newSession(env, userId) {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
  ).bind(await sha256(token), userId, now, now + SESSION_DAYS * 86400_000).run();
  return `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

async function logout(request, env) {
  const token = cookieToken(request);
  if (token) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(await sha256(token)).run();
  }
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

// ---------------------------------------------------------------------------
// Passwords: forgot (reset by email), change, unlock

async function forgotPassword(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.email", "Reset passwords");
  if (fail) {
    return fail;
  }
  if (!(await limited(env.EMAIL_LIMITER, request))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  if (!(await turnstileOk(env, config, body, request))) {
    return error(403, "bot_check", "Please complete the check and try again.");
  }
  const answer = { ok: true, message: "If there is a TizCat account with that address, a link to reset its password is on its way." };
  const email = normalizeEmail(body.email);
  const user = await env.DB.prepare("SELECT id FROM users WHERE email = ?1").bind(email).first();
  if (!user || (await tooManyLinks(env, user.id, "reset"))) {
    return json(answer);
  }
  const token = await newEmailToken(env, user.id, "reset", RESET_MINUTES * 60_000);
  const sent = await deliver(request, env, config, email, "reset", token);
  return json({ ...answer, ...testPart(sent) });
}

// A reset: the old password is unknown, so the old sync key cannot be
// unlocked. The page made a new one; the synced copy (locked with the old
// key) is deleted, and every session and TizCat browser is signed out. They
// upload their data again when signed in with the new password.
async function resetPassword(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.reset", "Reset passwords");
  if (fail) {
    return fail;
  }
  const now = Date.now();
  const link = await env.DB.prepare(
    "SELECT t.user_id, u.email FROM email_tokens t JOIN users u ON u.id = t.user_id " +
    "WHERE t.token_hash = ?1 AND t.kind = 'reset' AND t.used_at IS NULL AND t.expires_at > ?2",
  ).bind(await sha256(body.token), now).first();
  if (!link) {
    return error(400, "bad_link", "This link has expired or was already used. Ask for a new one.");
  }
  // The email salts the password's keys: a different one here would make
  // a password that never works.
  if (normalizeEmail(body.email) !== link.email) {
    return error(400, "wrong_email", "That is not the email address of the account this link is for.");
  }
  await env.SYNC.wipe(link.user_id);
  const salt = randomToken(16);
  const verifier = await verifierFor(pepper(env), salt, body.authKey);
  // An account that had no password gets one here; its sync passphrase
  // goes, as the new password now locks the (new) sync key.
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET salt = ?2, verifier = ?3, kdf = ?4, vault_key = ?5, email_verified = 1, " +
      "verified_at = COALESCE(verified_at, ?6), password_changed_at = ?6, updated_at = ?6, " +
      "sync_salt = NULL, sync_verifier = NULL WHERE id = ?1",
    ).bind(link.user_id, salt, verifier, KDF, body.vaultKey, now),
    // The link proves the inbox, so any waiting sign-up links go too.
    env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1").bind(link.user_id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(link.user_id),
    env.DB.prepare("UPDATE devices SET revoked_at = ?2 WHERE user_id = ?1 AND revoked_at IS NULL")
      .bind(link.user_id, now),
    env.DB.prepare("DELETE FROM known_browsers WHERE user_id = ?1").bind(link.user_id),
  ]);
  return json({ ok: true, email: link.email });
}

// A change: the page unlocked the sync key with the current password and
// locked it again with the new one, so nothing is lost and the TizCat
// browsers stay signed in. Other website sessions are logged out.
async function changePassword(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.changePassword", "Change passwords");
  if (fail) {
    return fail;
  }
  const user = await sessionUser(request, env, true);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  if (!(await limited(env.LOGIN_LIMITER, request, user.email))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  if (!(await passwordMatches(env, user, body.authKey))) {
    return error(401, "wrong_password", "Your current password is not right.");
  }
  const now = Date.now();
  const salt = randomToken(16);
  const verifier = await verifierFor(pepper(env), salt, body.newAuthKey);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET salt = ?2, verifier = ?3, kdf = ?4, vault_key = ?5, password_changed_at = ?6, " +
      "updated_at = ?6 WHERE id = ?1",
    ).bind(user.id, salt, verifier, KDF, body.vaultKey, now),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2")
      .bind(user.id, await sha256(cookieToken(request))),
    env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1 AND kind = 'reset'").bind(user.id),
    env.DB.prepare("DELETE FROM known_browsers WHERE user_id = ?1 AND token_hash != ?2")
      .bind(user.id, await sha256(cookieToken(request, KNOWN_COOKIE) || "")),
  ]);
  await deliver(request, env, config, user.email, "changed", null);
  return json({ ok: true });
}

// The locked sync key again, for a page that no longer has it (to turn on
// sync in a TizCat after the page was reloaded, or after signing in with a
// provider): the password is asked again, or, for an account with no
// password, its sync passphrase.
async function unlock(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.password", "Unlock");
  if (fail) {
    return fail;
  }
  const user = await sessionUser(request, env, true);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  if (!(await limited(env.LOGIN_LIMITER, request, user.email))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  const password = hasPassword(user);
  const lock = password ? user : user.sync_verifier ? { salt: user.sync_salt, verifier: user.sync_verifier } : null;
  if (!(await passwordMatches(env, lock, body.authKey))) {
    return error(401, "wrong_password", password ? "That password is not right." : "That sync passphrase is not right.");
  }
  return json({ ok: true, vaultKey: user.vault_key || null });
}

// An account with no password chooses a sync passphrase, which locks its
// sync key as a password would (the page made the key and locked it). Set
// once; `replace` is for a forgotten passphrase and, like a password reset,
// clears the synced copy and signs out its TizCat browsers, which upload
// their data again once sync is turned on with the new passphrase.
async function setSyncPassphrase(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.syncPassphrase", "Set sync passphrases");
  if (fail) {
    return fail;
  }
  const user = await sessionUser(request, env, true);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  if (!(await limited(env.LOGIN_LIMITER, request, user.email))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  if (hasPassword(user)) {
    return error(409, "has_password", "Your password locks your sync. Use it to turn on sync.");
  }
  if (user.sync_verifier && body.replace !== true) {
    return error(409, "passphrase_set", "You already chose a sync passphrase. Enter it to turn on sync.");
  }
  const now = Date.now();
  const salt = randomToken(16);
  const verifier = await verifierFor(pepper(env), salt, body.authKey);
  const steps = [
    env.DB.prepare(
      "UPDATE users SET sync_salt = ?2, sync_verifier = ?3, vault_key = ?4, updated_at = ?5 WHERE id = ?1",
    ).bind(user.id, salt, verifier, body.vaultKey, now),
  ];
  if (user.sync_verifier) {
    await env.SYNC.wipe(user.id);
    steps.push(env.DB.prepare("UPDATE devices SET revoked_at = ?2 WHERE user_id = ?1 AND revoked_at IS NULL")
      .bind(user.id, now));
  }
  await env.DB.batch(steps);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// The account and its TizCat browsers

async function me(request, env) {
  const session = await sessionUser(request, env);
  if (session) {
    return json({ ok: true, account: accountView(session) });
  }
  const device = await deviceFor(env, bearer(request));
  if (device) {
    const user = await env.DB.prepare(
      "SELECT id, email, email_verified, created_at, kdf, verifier, sync_verifier FROM users WHERE id = ?1",
    ).bind(device.accountId).first();
    if (user) {
      return json({ ok: true, account: accountView(user), device: { id: device.deviceId } });
    }
  }
  return error(401, "logged_out", "Not logged in.");
}

// With a password: the password. With none: the account's email typed, and
// a sign-in at the provider in the last 10 minutes, so a browser left logged
// in cannot delete the account on its own.
const FRESH_SIGN_IN_MINUTES = 10;

async function deleteAccount(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.delete", "Delete the account");
  if (fail) {
    return fail;
  }
  const user = await sessionUser(request, env, true);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  if (!(await limited(env.LOGIN_LIMITER, request, user.email))) {
    return error(429, "too_many", "Too many tries. Wait a minute and try again.");
  }
  if (hasPassword(user)) {
    if (!(await passwordMatches(env, user, body.authKey || ""))) {
      return error(401, "wrong_password", "That password is not right.");
    }
  } else {
    if (normalizeEmail(body.email || "") !== user.email) {
      return error(400, "wrong_email", "Type your account's email address exactly to confirm.");
    }
    if (Date.now() - user.session_at > FRESH_SIGN_IN_MINUTES * 60_000) {
      return error(401, "sign_in_again",
        `For your safety, sign in again first, then delete the account within ${FRESH_SIGN_IN_MINUTES} minutes.`);
    }
  }
  await removeAccount(env, user.id);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

async function listDevices(request, env) {
  const user = await sessionUser(request, env);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  const rows = await env.DB.prepare(
    "SELECT id, name, created_at, last_seen_at FROM devices " +
    "WHERE user_id = ?1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 50",
  ).bind(user.id).all();
  return json({
    ok: true,
    devices: rows.results.map((d) => ({
      id: d.id, name: d.name, linkedAt: d.created_at, lastSeenAt: d.last_seen_at,
    })),
  });
}

// Called by the account page inside TizCat: the token goes straight to
// TizCat Services, which keeps it; only its hash stays here.
async function linkDevice(request, env, config) {
  const { body, fail } = await pageBody(request, env, config, "account.device", "Sign in TizCat");
  if (fail) {
    return fail;
  }
  const user = await sessionUser(request, env);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM devices WHERE user_id = ?1 AND revoked_at IS NULL",
  ).bind(user.id).first();
  if (count && count.n >= 20) {
    return error(409, "too_many_devices", "Sign out a TizCat you no longer use first.");
  }
  const token = "tzd_" + randomToken(32);
  const id = "d_" + randomToken(12);
  const now = Date.now();
  const name = body.name.trim() || "TizCat";
  await env.DB.prepare(
    "INSERT INTO devices (id, token_hash, user_id, name, created_at, last_seen_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
  ).bind(id, await sha256(token), user.id, name, now).run();
  return json({ ok: true, device: { id, name }, token }, 201);
}

async function unlinkDevice(request, env, id) {
  const user = sameOrigin(request) ? await sessionUser(request, env) : null;
  const device = user ? null : await deviceFor(env, bearer(request));
  const owner = user ? user.id : device && device.deviceId === id ? device.accountId : null;
  if (!owner) {
    return error(401, "logged_out", "Not logged in.");
  }
  await env.DB.prepare(
    "UPDATE devices SET revoked_at = ?1 WHERE id = ?2 AND user_id = ?3 AND revoked_at IS NULL",
  ).bind(Date.now(), id, owner).run();
  return json({ ok: true });
}

async function syncSummary(request, env) {
  const user = await sessionUser(request, env);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  return json({ ok: true, ...(await env.SYNC.summary(user.id)) });
}

async function syncClear(request, env) {
  if (!sameOrigin(request)) {
    return error(403, "bad_origin", "Clear synced data on account.tizcat.com.");
  }
  const user = await sessionUser(request, env);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  await env.SYNC.wipe(user.id);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Sign in with Google, Microsoft or GitHub (oauth.js), and the account's
// ways to sign in.
//
// Rules (docs\ACCOUNTS_PLAN.md, section 5):
// - A provider account used before signs in to its TizCat account.
// - A new one joins the TizCat account with the same email only when the
//   provider vouches for the address (oauth.js says which do). It may also
//   make a new account (already confirmed: the provider vouched), or take
//   over one waiting for confirmation, whose unconfirmed password goes
//   (whoever typed it never proved the inbox).
// - When the provider does not vouch for the address, it cannot open or join
//   an account by email; the person logs in with a password and adds the
//   provider from the account page, which is safe because they proved the
//   account first.
// - At most one account at each provider per TizCat account; a provider
//   account belongs to one TizCat account; the last way to sign in cannot
//   be removed.

const THEN = ["sync", "delete"];

// A redirect within this site (or to a provider), with cookies to set.
function goTo(location, cookies = []) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }
  return secure(new Response(null, { status: 303, headers }));
}

async function oauthStart(request, url, env, provider) {
  const config = await liveConfig(env);
  if (!liveProviders(env, config).includes(provider)) {
    return goTo(`/#oauth=off&p=${provider}`);
  }
  const purpose = url.searchParams.get("purpose") === "link" ? "link" : "signin";
  const asked = url.searchParams.get("then");
  const then = THEN.includes(asked) ? asked : null;
  let userId = null;
  if (purpose === "link") {
    const user = await sessionUser(request, env);
    if (!user) {
      return goTo(`/#oauth=logged-out&p=${provider}`);
    }
    userId = user.id;
  }
  const { location, cookie } = await beginSignIn(env, pepper(env), provider, { purpose, userId, then });
  return goTo(location, [cookie]);
}

async function oauthCallback(request, url, env, provider) {
  const clear = clearStateCookie();
  const config = await liveConfig(env);
  if (!liveProviders(env, config).includes(provider)) {
    return goTo(`/#oauth=off&p=${provider}`, [clear]);
  }
  if (!(await limited(env.LOGIN_LIMITER, request, "oauth"))) {
    return goTo(`/#oauth=too-many&p=${provider}`, [clear]);
  }
  const result = await finishSignIn(env, pepper(env), provider, url, readCookie(request, STATE_COOKIE));
  if (result.fail) {
    return goTo(`/#oauth=${result.fail}&p=${provider}`, [clear]);
  }
  return result.flow.k === "link"
    ? linkMethod(request, env, provider, result.flow, result.profile, clear)
    : signInWith(request, env, config, provider, result.flow, result.profile, clear);
}

async function signInWith(request, env, config, provider, flow, profile, clear) {
  const now = Date.now();
  const fields = "u.id, u.email, u.email_verified, u.created_at, u.suspended_at";
  let user = await env.DB.prepare(
    `SELECT ${fields} FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ?1 AND i.subject = ?2`,
  ).bind(provider, profile.subject).first();
  let made = false;
  if (user) {
    await env.DB.prepare(
      "UPDATE identities SET last_used_at = ?3, email = COALESCE(?4, email) WHERE provider = ?1 AND subject = ?2",
    ).bind(provider, profile.subject, now, profile.email).run();
  } else {
    if (!profile.emailVerified || !profile.email) {
      return goTo(`/#oauth=unverified&p=${provider}`, [clear]);
    }
    const email = profile.email;
    const existing = await env.DB.prepare(
      "SELECT id, email, email_verified, created_at, suspended_at FROM users u WHERE email = ?1",
    ).bind(email).first();
    if (existing && existing.email_verified) {
      const taken = await env.DB.prepare(
        "SELECT 1 AS n FROM identities WHERE user_id = ?1 AND provider = ?2").bind(existing.id, provider).first();
      if (taken) {
        return goTo(`/#oauth=one-each&p=${provider}`, [clear]);
      }
      if (existing.suspended_at) {
        return goTo(`/#oauth=suspended&p=${provider}`, [clear]);
      }
      await addIdentity(env, existing.id, provider, profile, now);
      user = existing;
    } else if (existing) {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE users SET salt = '', verifier = '', kdf = 'none', vault_key = NULL, email_verified = 1, " +
          "verified_at = ?2, updated_at = ?2 WHERE id = ?1 AND email_verified = 0",
        ).bind(existing.id, now),
        env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1").bind(existing.id),
        identityInsert(env, existing.id, provider, profile, now),
      ]);
      user = { ...existing, email_verified: 1 };
      made = true;
    } else {
      if (!config.features.signup) {
        return goTo(`/#oauth=signup-closed&p=${provider}`, [clear]);
      }
      const id = "u_" + randomToken(12);
      const inserted = await env.DB.prepare(
        "INSERT INTO users (id, email, salt, verifier, kdf, vault_key, email_verified, created_at, updated_at, verified_at) " +
        "VALUES (?1, ?2, '', '', 'none', NULL, 1, ?3, ?3, ?3) ON CONFLICT(email) DO NOTHING",
      ).bind(id, email, now).run();
      if (!inserted.meta.changes) {
        return goTo(`/#oauth=failed&p=${provider}`, [clear]);
      }
      await addIdentity(env, id, provider, profile, now);
      user = { id, email, email_verified: 1, created_at: now, suspended_at: null };
      made = true;
    }
  }
  if (user.suspended_at) {
    return goTo(`/#oauth=suspended&p=${provider}`, [clear]);
  }
  if (!user.email_verified) {
    return goTo(`/#oauth=failed&p=${provider}`, [clear]);
  }
  const session = await newSession(env, user.id);
  const known = await rememberBrowser(request, env, user.id);
  const then = flow.t ? `&then=${flow.t}` : "";
  return goTo(`/#oauth=${made ? "welcome" : "ok"}&p=${provider}${then}`, [clear, session, known]);
}

async function linkMethod(request, env, provider, flow, profile, clear) {
  const user = await sessionUser(request, env);
  if (!user || user.id !== flow.u) {
    return goTo(`/#oauth=logged-out&p=${provider}`, [clear]);
  }
  const owner = await env.DB.prepare(
    "SELECT user_id FROM identities WHERE provider = ?1 AND subject = ?2").bind(provider, profile.subject).first();
  if (owner) {
    return goTo(`/#oauth=${owner.user_id === user.id ? "already" : "taken"}&p=${provider}`, [clear]);
  }
  const mine = await env.DB.prepare(
    "SELECT 1 AS n FROM identities WHERE user_id = ?1 AND provider = ?2").bind(user.id, provider).first();
  if (mine) {
    return goTo(`/#oauth=one-each&p=${provider}`, [clear]);
  }
  await addIdentity(env, user.id, provider, profile, Date.now());
  return goTo(`/#oauth=added&p=${provider}`, [clear]);
}

function identityInsert(env, userId, provider, profile, now) {
  return env.DB.prepare(
    "INSERT INTO identities (provider, subject, user_id, email, created_at, last_used_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
  ).bind(provider, profile.subject, userId, profile.email || null, now);
}

async function addIdentity(env, userId, provider, profile, now) {
  await identityInsert(env, userId, provider, profile, now).run();
}

async function listMethods(request, env, config) {
  const user = await sessionUser(request, env);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  const rows = await env.DB.prepare(
    "SELECT provider, email, created_at, last_used_at FROM identities WHERE user_id = ?1 ORDER BY created_at",
  ).bind(user.id).all();
  return json({
    ok: true,
    password: hasPassword(user),
    methods: rows.results.map((r) => ({
      provider: r.provider, name: providerName(r.provider), email: r.email, addedAt: r.created_at, lastUsedAt: r.last_used_at,
    })),
    available: liveProviders(env, config),
  });
}

async function removeMethod(request, env, provider) {
  if (!sameOrigin(request)) {
    return error(403, "bad_origin", "Change ways to sign in on account.tizcat.com.");
  }
  const user = await sessionUser(request, env);
  if (!user) {
    return error(401, "logged_out", "Not logged in.");
  }
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM identities WHERE user_id = ?1").bind(user.id).first();
  const others = (count ? count.n : 0) - 1 + (hasPassword(user) ? 1 : 0);
  if (others < 1) {
    return error(409, "last_method",
      "This is your only way to sign in, so it cannot be removed. Add another one first.");
  }
  const gone = await env.DB.prepare("DELETE FROM identities WHERE user_id = ?1 AND provider = ?2")
    .bind(user.id, provider).run();
  return gone.meta.changes ? json({ ok: true }) : error(404, "not_found", "That is not one of your ways to sign in.");
}

// ---------------------------------------------------------------------------
// Email links

async function newEmailToken(env, userId, kind, lifetime, creds = {}) {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO email_tokens (token_hash, user_id, kind, created_at, expires_at, salt, verifier, kdf, vault_key) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
  ).bind(await sha256(token), userId, kind, now, now + lifetime,
    creds.salt || null, creds.verifier || null, creds.kdf || null, creds.vault_key || null).run();
  return token;
}

async function tooManyLinks(env, userId, kind) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = ?1 AND kind = ?2 AND created_at > ?3",
  ).bind(userId, kind, Date.now() - 3600_000).first();
  return !!row && row.n >= LINKS_PER_HOUR;
}

// Sends one of the account emails, or, for a test address with the test
// secret, hands the token back instead.
async function deliver(request, env, config, email, kind, token) {
  if (email.endsWith(TEST_DOMAIN)) {
    return request && testCaller(request, env) ? { ok: true, test: token } : { ok: false, reason: "test address" };
  }
  if (!config.features.email) {
    return { ok: false, reason: "email is switched off" };
  }
  const message = kind === "verify" ? verifyEmail(`${ORIGIN}/#verify=${token}`, VERIFY_HOURS)
    : kind === "reset" ? resetEmail(`${ORIGIN}/#reset=${token}&email=${encodeURIComponent(email)}`, RESET_MINUTES)
      : passwordChangedEmail();
  return sendMail(env, config, { to: email, ...message });
}

function testCaller(request, env) {
  const given = request.headers.get("x-tizcat-test") || "";
  const secret = env.TEST_SECRET || "";
  if (secret.length < 32 || given.length !== secret.length) {
    return false;
  }
  const enc = new TextEncoder();
  return sameBytes(enc.encode(given), enc.encode(secret));
}

function testPart(sent) {
  return sent && sent.test ? { test: { token: sent.test } } : {};
}

// ---------------------------------------------------------------------------
// Helpers

// password: whether it has one. syncLock: what locks its sync key, so the
// page knows what to ask for: "password", "passphrase", or "none" (an
// account with no password that has not chosen a sync passphrase yet).
function accountView(user) {
  const password = hasPassword(user);
  return {
    email: user.email,
    verified: !!user.email_verified,
    createdAt: user.created_at,
    password,
    syncLock: password ? "password" : user.sync_verifier ? "passphrase" : "none",
  };
}

// Accounts made with a provider have kdf 'none' and no verifier.
function hasPassword(user) {
  return !!user && user.kdf !== "none" && !!user.verifier;
}

function pepper(env) {
  if (!env.PASSWORD_PEPPER || env.PASSWORD_PEPPER.length < 32) {
    throw new Error("PASSWORD_PEPPER is not set");
  }
  return env.PASSWORD_PEPPER;
}

// The same work whether or not the account exists, so timing tells nothing.
async function passwordMatches(env, user, authKey) {
  const salt = user ? user.salt : randomToken(16);
  const verifier = await verifierFor(pepper(env), salt, authKey);
  return !!user && sameBytes(fromBase64Url(verifier), fromBase64Url(user.verifier));
}

async function limited(limiter, request, extra = "") {
  if (!limiter) {
    return true;
  }
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const { success } = await limiter.limit({ key: `${ip}|${extra}` });
  return success;
}

// Cookie-based calls must come from the account site's own pages.
function sameOrigin(request) {
  return request.headers.get("origin") === ORIGIN;
}

function clearCookie() {
  return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function cookieToken(request, cookieName = COOKIE) {
  const value = readCookie(request, cookieName);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function readCookie(request, cookieName) {
  const cookies = request.headers.get("cookie") || "";
  for (const part of cookies.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === cookieName) {
      return rest.join("=");
    }
  }
  return null;
}

function bearer(request) {
  const header = request.headers.get("authorization") || "";
  const m = header.match(/^Bearer (tzd_[A-Za-z0-9_-]{43})$/);
  return m ? m[1] : null;
}

// The logged-in account (with its password verifier and locked sync key
// when `full`), or null.
async function sessionUser(request, env, full = false) {
  const token = cookieToken(request);
  if (!token) {
    return null;
  }
  const fields = full
    ? "u.id, u.email, u.email_verified, u.created_at, u.salt, u.verifier, u.kdf, u.vault_key, " +
      "u.sync_salt, u.sync_verifier, s.created_at AS session_at"
    : "u.id, u.email, u.email_verified, u.created_at, u.verifier, u.kdf, u.sync_verifier";
  return env.DB.prepare(
    `SELECT ${fields} FROM sessions s JOIN users u ON u.id = s.user_id ` +
    "WHERE s.token_hash = ?1 AND s.expires_at > ?2",
  ).bind(await sha256(token), Date.now()).first();
}

async function deviceFor(env, token) {
  if (!token || !/^tzd_[A-Za-z0-9_-]{43}$/.test(token)) {
    return null;
  }
  const row = await env.DB.prepare(
    "SELECT id, user_id, last_seen_at FROM devices WHERE token_hash = ?1 AND revoked_at IS NULL",
  ).bind(await sha256(token)).first();
  if (!row) {
    return null;
  }
  // Note when it was last seen, at most once an hour (D1's free plan allows
  // 100,000 written rows a day).
  const now = Date.now();
  if (now - row.last_seen_at > 3600_000) {
    await env.DB.prepare("UPDATE devices SET last_seen_at = ?1 WHERE id = ?2").bind(now, row.id).run();
  }
  return { deviceId: row.id, accountId: row.user_id };
}

// What the page needs for the bot check: Turnstile's site key (public; it
// is in every page that shows the widget) while the check is on.
// Also whether this browser is remembered by an account (not which one):
// the page then tries a log-in without the check first.
// And which sign-in buttons to show (providers set up and switched on).
async function pageChecks(request, env, config) {
  const siteKey = config.features.turnstile && config.turnstile && config.turnstile.siteKey;
  const knownBrowser = siteKey ? !!(await rememberedFor(request, env)) : false;
  return json({ ok: true, turnstile: siteKey ? { siteKey } : null, knownBrowser, providers: liveProviders(env, config) });
}

function liveProviders(env, config) {
  return config.features.socialSignIn ? enabledProviders(env) : [];
}

// The account that remembers this browser (its id), or null.
async function rememberedFor(request, env) {
  const token = cookieToken(request, KNOWN_COOKIE);
  if (!token) {
    return null;
  }
  const row = await env.DB.prepare(
    "SELECT user_id FROM known_browsers WHERE token_hash = ?1 AND expires_at > ?2",
  ).bind(await sha256(token), Date.now()).first();
  return row ? row.user_id : null;
}

// After a correct password: a new note for this browser (the old one, if
// any, is dropped, as are the account's expired ones). Answers the cookie.
async function rememberBrowser(request, env, userId) {
  const now = Date.now();
  const token = randomToken(32);
  const old = cookieToken(request, KNOWN_COOKIE);
  const steps = [
    env.DB.prepare(
      "INSERT INTO known_browsers (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(await sha256(token), userId, now, now + KNOWN_DAYS * 86400_000),
    env.DB.prepare("DELETE FROM known_browsers WHERE user_id = ?1 AND expires_at <= ?2").bind(userId, now),
  ];
  if (old) {
    steps.push(env.DB.prepare("DELETE FROM known_browsers WHERE token_hash = ?1").bind(await sha256(old)));
  }
  await env.DB.batch(steps);
  return `${KNOWN_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${KNOWN_DAYS * 86400}`;
}

// Turnstile (Cloudflare's free bot check) on the four forms that anyone can
// send: create an account, log in, forgot password, send the link again.
// Only while switched on in config.json; until then every request passes.
// The automated tests (a test address with the tests' secret) skip it, as
// no browser solves it for them. A token counts once, and only from this
// site.
async function turnstileOk(env, config, body, request) {
  if (!config.features.turnstile) {
    return true;
  }
  if (normalizeEmail(body.email || "").endsWith(TEST_DOMAIN) && testCaller(request, env)) {
    return true;
  }
  if (!body.turnstile || !env.TURNSTILE_SECRET) {
    return false;
  }
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", body.turnstile);
  form.append("remoteip", request.headers.get("cf-connecting-ip") || "");
  try {
    const answer = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form,
    });
    const result = await answer.json();
    return result.success === true && result.hostname === new URL(ORIGIN).hostname;
  } catch (e) {
    console.error("turnstile", e && e.message);
    return false;
  }
}
