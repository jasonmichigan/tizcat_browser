// The TizCat account page: create an account (confirmed by email), log in
// and out, forgot and change password, and, inside TizCat, turn on sync by
// handing TizCat Services a device token and the account's sync key.
// Signing in with Google, Microsoft or GitHub is done by the server
// (/oauth/<provider>/start); it comes back here with #oauth=<what happened>.
// Accounts made that way have no password: a sync passphrase, chosen the
// first time sync is turned on, locks their sync key instead.
//
// The password never leaves this page. It becomes two keys here
// (password.js, copied from servers\shared by deploy.ps1): authKey, sent to
// log in, and wrapKey, which unlocks the account's sync key (vault.js) and
// is never sent. So the server stores what TizCat syncs without being able
// to read it.
import { accountKeys, MIN_PASSWORD_LENGTH, validEmail } from "./password.js";
import { newVaultKey, unwrapVaultKey, wrapVaultKey } from "./vault.js";

// TizCat Services, the built-in module that syncs. Its ID is fixed by the
// key in tizcat\modules\services\manifest.json.
const SERVICES_ID = "genbfkjaiacbeljlbeodfphddkkdohcp";
const KINDS = {
  bookmarks: "Bookmarks",
  settings: "Settings",
  tizcat: "TizCat Rewards and New Tab choices",
  wallet: "JibWallet",
};

const $ = (selector, root = document) => root.querySelector(selector);
const views = ["wait", "login", "signup", "check-email", "forgot", "reset", "account"];
let account = null;       // the logged-in account
let vaultKey = null;      // its sync key, unlocked, in this page's memory only
let pendingEmail = "";    // the address waiting for its confirmation email
let resetToken = null;
let wantSync = false;     // opened by TizCat's "sign-in and sync" button (#sync)
let providers = [];       // the sign-in buttons the server offers
let methods = [];         // the logged-in account's providers
let oauthNote = null;     // back from a provider: {outcome, provider, then}

const PROVIDER_NAMES = { google: "Google", microsoft: "Microsoft", github: "GitHub", linkedin: "LinkedIn", facebook: "Facebook" };
const providerName = (p) => PROVIDER_NAMES[p] || "That service";

function show(view) {
  for (const v of views) {
    $(`#view-${v}`).hidden = v !== view;
  }
  if (checksReady) {
    checksReady.then((on) => on && renderShown());
  }
  const focus = $(`#view-${view} input`);
  if (focus && view !== "account") {
    focus.focus();
  }
}

// The automated tests put a secret here to use @test.tizcat.com addresses
// (no email is sent to them; the server checks the secret).
function testHeaders() {
  try {
    const secret = localStorage.getItem("tizcat-test-secret");
    return secret ? { "x-tizcat-test": secret } : {};
  } catch {
    return {};
  }
}

async function call(method, path, body) {
  const options = { method, headers: testHeaders(), credentials: "same-origin" };
  if (body) {
    options.headers["content-type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  try {
    const response = await fetch(path, options);
    const data = await response.json().catch(() => ({ ok: false, error: { message: "No answer." } }));
    return { status: response.status, ...data };
  } catch {
    return { status: 0, ok: false, error: { code: "offline", message: "Could not reach TizCat. Check your connection and try again." } };
  }
}

const problem = (result) => (result.error && result.error.message) || "That did not work. Please try again.";

// ---------------------------------------------------------------------------
// The bot check (Turnstile, Cloudflare's), on the four forms anyone can send,
// while the server has it switched on. On log-in, forgot password and send
// again it runs when the form is sent: most people see nothing, a few are
// asked to tick one box. On sign-up (data-visible) Cloudflare's widget shows
// and checks as soon as the form appears, so it is usually ticked before the
// form is filled in. Each form has its own widget; each answer counts once.

const TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const widgets = new Map();    // box -> {id, used, pending, visible, token, render}
let checksReady = null;       // resolves to true when the check is on
let knownBrowser = false;     // an account remembers this browser: log-in tries without the check first

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

async function startChecks() {
  const result = await call("GET", "/v1/account/checks");
  knownBrowser = !!result.knownBrowser;
  providers = result.ok && Array.isArray(result.providers) ? result.providers : [];
  showProviders();
  if (!result.ok || !result.turnstile) {
    return false;
  }
  try {
    await loadScript(TURNSTILE);
  } catch {
    return true;  // blocked or offline: the form then says the check did not finish
  }
  const siteKey = result.turnstile.siteKey;
  for (const box of document.querySelectorAll(".turnstile")) {
    const where = box.closest("form") || box.closest("section");
    const visible = box.hasAttribute("data-visible");
    const entry = { id: null, used: false, pending: null, visible, token: "", render: null };
    const finish = (token) => {
      const done = entry.pending;
      entry.pending = null;
      if (done) {
        done(token);
      }
    };
    box.hidden = false;
    if (visible) {
      // Shown, and checking as soon as its form is on screen; a new answer
      // comes by itself after each use and when one grows old.
      entry.render = () => {
        entry.id = globalThis.turnstile.render(box, {
          sitekey: siteKey,
          theme: "auto",
          size: "flexible",
          "refresh-expired": "auto",
          "response-field": false,
          callback: (token) => {
            if (entry.pending) {
              finish(token);
              useUp(entry);
            } else {
              entry.token = token;
            }
          },
          "expired-callback": () => {
            entry.token = "";
          },
          "error-callback": () => {
            entry.token = "";
            finish(null);
            return true;
          },
          "timeout-callback": () => {
            entry.token = "";
          },
        });
      };
    } else {
      entry.id = globalThis.turnstile.render(box, {
        sitekey: siteKey,
        execution: "execute",
        appearance: "interaction-only",
        "response-field": false,
        callback: (token) => finish(token),
        "before-interactive-callback": () => say(where, "Please tick the box above to continue.", true),
        "error-callback": () => {
          finish(null);
          return true;
        },
        "timeout-callback": () => finish(null),
      });
    }
    widgets.set(box, entry);
  }
  renderShown();
  return true;
}

// Shows the visible widgets whose form is on screen (once each).
function renderShown() {
  for (const [box, entry] of widgets) {
    if (entry.render && entry.id === null && box.offsetParent !== null) {
      entry.render();
    }
  }
}

// An answer counts once: the widget starts on the next one right away.
function useUp(entry) {
  entry.token = "";
  setTimeout(() => globalThis.turnstile.reset(entry.id), 0);
}

// A fresh answer from the check for the form (or view) `where`: "" when the
// check is off, null when it could not be had. The automated tests (a test
// address, with the tests' secret) skip it, as the server does for them.
async function checkToken(where, email = "") {
  if (!(await checksReady)) {
    return "";
  }
  if (testHeaders()["x-tizcat-test"] && /@test\.tizcat\.com$/i.test(email)) {
    return "";
  }
  const box = $(".turnstile", where);
  const entry = box && widgets.get(box);
  if (!entry || !globalThis.turnstile) {
    return null;
  }
  if (entry.visible) {
    if (entry.id === null) {
      renderShown();
    }
    if (entry.token) {
      const token = entry.token;
      useUp(entry);
      return token;
    }
    // Not ticked yet: the answer is used as soon as it comes.
    say(where, "Please wait for the check above to finish, or tick its box.", true);
    return new Promise((resolve) => {
      if (entry.pending) {
        entry.pending(null);
      }
      entry.pending = resolve;
    });
  }
  return new Promise((resolve) => {
    if (entry.pending) {
      entry.pending(null);
    }
    entry.pending = resolve;
    if (entry.used) {
      globalThis.turnstile.reset(entry.id);
    }
    entry.used = true;
    globalThis.turnstile.execute(box);
  });
}

const NO_CHECK = "The safety check did not finish. Please try again in a moment.";
const withCheck = (body, token) => (token ? { ...body, turnstile: token } : body);

// TizCat Services answers only inside TizCat (externally_connectable).
function services(message) {
  return new Promise((resolve) => {
    const runtime = globalThis.chrome && globalThis.chrome.runtime;
    if (!runtime || !runtime.sendMessage) {
      resolve(null);
      return;
    }
    try {
      runtime.sendMessage(SERVICES_ID, message, (reply) => {
        resolve(runtime.lastError ? null : reply || null);
      });
    } catch {
      resolve(null);
    }
  });
}

function say(where, text, ok = false) {
  const box = where.classList && where.classList.contains("message") ? where : $(".message", where);
  box.textContent = text;
  box.classList.toggle("ok", ok);
}

function notice(text) {
  const box = $("#login-notice");
  box.textContent = text;
  box.hidden = !text;
}

async function busy(button, work) {
  button.disabled = true;
  try {
    return await work();
  } finally {
    button.disabled = false;
  }
}

function checkNewPassword(form, password, again, what = "passwords") {
  if (password.length < MIN_PASSWORD_LENGTH) {
    say(form, `Please use at least ${MIN_PASSWORD_LENGTH} characters.`);
    return false;
  }
  if (password !== again) {
    say(form, `The two ${what} are not the same.`);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Sign in with Google, Microsoft or GitHub

// The buttons on the log-in and sign-up forms, for the providers the server
// offers. Opened from TizCat's sync button, they come back to turn on sync.
function showProviders() {
  for (const block of document.querySelectorAll(".providers")) {
    block.hidden = !providers.length;
    for (const link of block.querySelectorAll("a.provider")) {
      const p = link.dataset.provider;
      link.hidden = !providers.includes(p);
      link.href = `/oauth/${p}/start${wantSync ? "?then=sync" : ""}`;
    }
  }
}

// What the server's #oauth=<outcome> means: [words, good news?].
function oauthMessage(outcome, provider) {
  const name = providerName(provider);
  switch (outcome) {
    case "ok": return ["", true];
    case "welcome": return [`Your TizCat account is ready. You sign in with ${name}.`, true];
    case "added": return [`${name} is now one of your ways to sign in.`, true];
    case "already": return [`That ${name} account is already one of your ways to sign in.`, true];
    case "taken": return [`That ${name} account is already used by another TizCat account. Log in to that account to use it, or remove ${name} from it first.`, false];
    case "one-each": return [`Your TizCat account already has a ${name} sign-in. To use a different ${name} account, remove the first one from your account page.`, false];
    case "unverified": return provider === "facebook"
      ? ["Facebook does not tell TizCat whether an email address is confirmed, so Facebook cannot open or join a TizCat account by itself. Create an account with your email address (or log in another way), then add Facebook from your account page; after that, this button signs you in.", false]
      : [`${name} did not confirm the email address of that account, so it cannot open or join a TizCat account by itself. Create an account with your email address (or log in), then add ${name} from your account page.`, false];
    case "cancelled": return [`Signing in with ${name} was cancelled.`, false];
    case "expired": return ["That sign-in took too long or was started in another tab. Please try again.", false];
    case "provider": return [`${name} did not finish the sign-in. Please try again.`, false];
    case "suspended": return ["This account is suspended. To ask about it, write to hamid@tizcat.com or ramona@tizcat.com.", false];
    case "signup-closed": return ["New accounts are not open yet.", false];
    case "off": return [`Signing in with ${name} is not available right now.`, false];
    case "logged-out": return [`Log in first, then add ${name} from your account page.`, false];
    case "too-many": return ["Too many tries. Wait a minute and try again.", false];
    default: return ["Something went wrong. Please try again.", false];
  }
}

function accountNotice(text) {
  const box = $("#account-notice");
  box.textContent = text;
  box.hidden = !text;
}

// The word for what locks this account's sync key.
const secretWord = () => (account && account.password === false ? "sync passphrase" : "password");

async function refreshMethods() {
  const list = $("#method-list");
  const add = $("#method-add");
  const result = await call("GET", "/v1/account/methods");
  list.textContent = "";
  add.textContent = "";
  methods = result.ok ? result.methods : [];
  if (!result.ok) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Could not be read just now.";
    list.append(li);
    return;
  }
  const total = methods.length + (result.password ? 1 : 0);
  if (result.password) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = "Email and password";
    li.append(name);
    list.append(li);
  }
  for (const m of methods) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = `${m.name}${m.email ? ` (${m.email})` : ""}, added ${new Date(m.addedAt).toLocaleDateString()}`;
    li.append(name);
    if (total > 1) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "secondary";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => busy(remove, async () => {
        if (!confirm(`Remove ${m.name} from your ways to sign in?`)) {
          return;
        }
        const gone = await call("DELETE", `/v1/account/methods/${m.provider}`);
        say($("#method-message"), gone.ok ? `${m.name} was removed.` : problem(gone), gone.ok);
        await refreshMethods();
      }));
      li.append(remove);
    }
    list.append(li);
  }
  for (const p of result.available || []) {
    if (methods.some((m) => m.provider === p)) {
      continue;
    }
    const link = document.createElement("a");
    link.className = "button-link";
    link.href = `/oauth/${p}/start?purpose=link`;
    link.textContent = `Add ${providerName(p)}`;
    add.append(link);
  }
  if (!result.password && methods.length) {
    $("#password-none-who").textContent =
      `You sign in with ${methods.map((m) => m.name).join(" or ")}, and your account has no TizCat password.`;
  }
}

// Password accounts and accounts with no password see different forms.
function applyAccountKind() {
  const password = account.password !== false;
  $("#password-open").hidden = !password;
  $("#password-form").hidden = true;
  $("#password-none").hidden = password;
  $("#delete-password").hidden = !password;
  $("#delete-email").hidden = password;
  $("#delete-again").hidden = true;
  $("#sync-unlock-label").textContent = `Your ${secretWord()}, to turn on sync`;
}

// An account with no password chooses its sync passphrase (or a new one,
// when it is forgotten: the synced copy is then cleared).
function openPassphrase(replace) {
  const form = $("#passphrase-form");
  form.dataset.replace = replace ? "1" : "";
  form.hidden = false;
  $("#sync-unlock").hidden = true;
  $("#sync-on").hidden = true;
  $("#passphrase-forgot").hidden = true;
  say($("#sync-message"), replace
    ? "Choose a new sync passphrase. Your synced copy will be cleared and uploaded again from your TizCat browsers."
    : "Choose a sync passphrase to turn on sync.", true);
  form.password.focus();
}

async function choosePassphrase(form) {
  if (!checkNewPassword(form, form.password.value, form.password2.value, "passphrases")) {
    return;
  }
  const replace = form.dataset.replace === "1";
  if (replace && !confirm("Clear your synced copy and choose a new sync passphrase? Your TizCat browsers keep their data and upload it again when sync is turned on with the new passphrase.")) {
    return;
  }
  say(form, "Securing your passphrase...", true);
  const keys = await accountKeys(form.password.value, account.email);
  const key = newVaultKey();
  const locked = await wrapVaultKey(keys.wrapKey, key);
  const result = await call("POST", "/v1/account/sync-passphrase",
    { authKey: keys.authKey, vaultKey: locked, ...(replace ? { replace: true } : {}) });
  if (!result.ok) {
    say(form, problem(result));
    return;
  }
  vaultKey = key;
  account.syncLock = "passphrase";
  form.reset();
  say(form, "");
  form.hidden = true;
  say($("#sync-message"), "Your sync passphrase is saved.", true);
  const here = await services({ type: "tizcat.hello" });
  if (here && !here.linked) {
    await busy($("#sync-on"), turnOnSync);
  } else {
    await Promise.all([refreshDevices(), refreshSync(), refreshSynced()]);
  }
}

// Deleting an account with no password needs a sign-in in the last few
// minutes: buttons to sign in again, which come back to the delete form.
function showSignInAgain() {
  const box = $("#delete-again");
  box.textContent = "";
  for (const m of methods) {
    const link = document.createElement("a");
    link.className = "button-link";
    link.href = `/oauth/${m.provider}/start?then=delete`;
    link.textContent = `Sign in again with ${m.name}`;
    box.append(link);
  }
  box.hidden = !methods.length;
}

function openDelete(text) {
  $("#delete-form").hidden = false;
  $("#delete-open").hidden = true;
  if (text) {
    say($("#delete-form"), text, true);
  }
  const field = account.password === false ? $("#delete-form").email : $("#delete-form").password;
  field.focus();
}

// ---------------------------------------------------------------------------
// Create an account, confirm it

async function signup(form) {
  const email = form.email.value.trim();
  if (!validEmail(email)) {
    say(form, "Please enter your email address.");
    return;
  }
  if (!checkNewPassword(form, form.password.value, form.password2.value)) {
    return;
  }
  if (!form.agree.checked) {
    say(form, "Please agree to the Terms of Service and Privacy Policy to continue.");
    return;
  }
  say(form, "Securing your password...", true);
  const [keys, token] = await Promise.all([accountKeys(form.password.value, email), checkToken(form, email)]);
  if (token === null) {
    say(form, NO_CHECK);
    return;
  }
  // The account's sync key, made here and locked with the password.
  const locked = await wrapVaultKey(keys.wrapKey, newVaultKey());
  const result = await call("POST", "/v1/account/signup",
    withCheck({ email, authKey: keys.authKey, vaultKey: locked }, token));
  if (!result.ok) {
    say(form, problem(result));
    return;
  }
  form.reset();
  say(form, "");
  pendingEmail = result.email;
  if (result.test) {
    document.body.dataset.testToken = result.test.token;
  }
  $("#check-email-address").textContent = result.email;
  say($("#view-check-email"), "");
  location.hash = "#check-email";
  show("check-email");
}

async function resend(where, email) {
  say(where, "One moment...", true);
  const token = await checkToken(where, email);
  if (token === null) {
    say(where, NO_CHECK);
    return;
  }
  const result = await call("POST", "/v1/account/resend-verification", withCheck({ email }, token));
  if (result.test) {
    document.body.dataset.testToken = result.test.token;
  }
  say(where, result.ok ? "If your account is waiting to be confirmed, a new link is on its way." : problem(result), result.ok);
}

async function confirmEmail(token) {
  show("wait");
  const result = await call("POST", "/v1/account/verify-email", { token });
  show("login");
  if (result.ok) {
    $("#login-form").email.value = result.email;
    notice("Your email is confirmed and your TizCat account is active. Log in to start.");
    $("#login-form").password.focus();
  } else {
    notice(problem(result));
  }
}

// ---------------------------------------------------------------------------
// Log in, out

async function login(form) {
  const email = form.email.value.trim();
  const password = form.password.value;
  $("#resend-button").hidden = true;
  if (!validEmail(email)) {
    say(form, "Please enter your email address.");
    return;
  }
  if (!password) {
    say(form, "Please enter your password.");
    return;
  }
  say(form, "Securing your password...", true);
  // A remembered browser skips the check; the server decides, by account.
  const skip = (await checksReady) && knownBrowser;
  const [keys, token] = await Promise.all([accountKeys(password, email), skip ? "" : checkToken(form, email)]);
  if (token === null) {
    say(form, NO_CHECK);
    return;
  }
  let result = await call("POST", "/v1/account/login", withCheck({ email, authKey: keys.authKey }, token));
  if (skip && result.error && result.error.code === "bot_check") {
    // Remembered by another account, not this one: the check after all.
    const again = await checkToken(form, email);
    if (again === null) {
      say(form, NO_CHECK);
      return;
    }
    result = await call("POST", "/v1/account/login", withCheck({ email, authKey: keys.authKey }, again));
  }
  if (!result.ok) {
    const hint = result.error && result.error.code === "wrong_login" && providers.length
      ? " If you made your account with a button above, use that button." : "";
    say(form, problem(result) + hint);
    if (result.error && result.error.code === "not_verified") {
      pendingEmail = email;
      $("#resend-button").hidden = false;
    }
    return;
  }
  knownBrowser = true;  // the server just remembered this browser
  vaultKey = result.vaultKey ? await unwrapVaultKey(keys.wrapKey, result.vaultKey).catch(() => null) : null;
  form.reset();
  say(form, "");
  notice("");
  location.hash = "";
  await showAccount(result.account);
}

async function logout() {
  await call("POST", "/v1/account/logout");
  account = null;
  vaultKey = null;
  location.hash = "#login";
  show("login");
}

// ---------------------------------------------------------------------------
// Forgot and reset the password

async function forgot(form) {
  const email = form.email.value.trim();
  if (!validEmail(email)) {
    say(form, "Please enter your email address.");
    return;
  }
  say(form, "One moment...", true);
  const token = await checkToken(form, email);
  if (token === null) {
    say(form, NO_CHECK);
    return;
  }
  const result = await call("POST", "/v1/account/forgot-password", withCheck({ email }, token));
  if (result.test) {
    document.body.dataset.testToken = result.test.token;
  }
  say(form, result.ok ? "If there is a TizCat account with that address, a link to reset its password is on its way. It works for an hour." : problem(result), result.ok);
}

async function reset(form) {
  const email = form.email.value.trim();
  if (!validEmail(email)) {
    say(form, "Please enter your account's email address.");
    return;
  }
  if (!checkNewPassword(form, form.password.value, form.password2.value)) {
    return;
  }
  say(form, "Securing your password...", true);
  const keys = await accountKeys(form.password.value, email);
  // The old sync key cannot be unlocked without the old password: a new one.
  const locked = await wrapVaultKey(keys.wrapKey, newVaultKey());
  const result = await call("POST", "/v1/account/reset-password",
    { token: resetToken, email, authKey: keys.authKey, vaultKey: locked });
  if (!result.ok) {
    say(form, problem(result));
    return;
  }
  resetToken = null;
  form.reset();
  say(form, "");
  location.hash = "#login";
  show("login");
  $("#login-form").email.value = result.email;
  notice("Your password is changed. Log in with your new password, then turn on sync again in your TizCat browsers.");
  $("#login-form").password.focus();
}

// ---------------------------------------------------------------------------
// The account page

async function showAccount(who) {
  account = who;
  $("#account-email").textContent = who.email;
  say($("#account-message"), "");
  say($("#method-message"), "");
  accountNotice("");
  applyAccountKind();
  show("account");
  await Promise.all([refreshDevices(), refreshSync(), refreshSynced(), refreshMethods()]);
  const note = oauthNote;
  oauthNote = null;
  if (note) {
    const [text] = oauthMessage(note.outcome, note.provider);
    accountNotice(text);
    if (note.then === "delete") {
      openDelete("You signed in again. Type your email address to delete your account.");
      return;
    }
  }
  await autoSync();
}

// Opened from TizCat's profile menu (#sync): sync turns on by itself once
// logged in. Right after logging in with a password the page holds the sync
// key; otherwise it asks once for the password (or the sync passphrase) to
// unlock it, or, for an account with no password, to choose a passphrase.
async function autoSync() {
  if (!wantSync) {
    return;
  }
  wantSync = false;
  const here = await services({ type: "tizcat.hello" });
  if (!here || here.linked) {
    return;  // not inside TizCat, or sync is already on (the page says so)
  }
  if (vaultKey) {
    await busy($("#sync-on"), turnOnSync);
    return;
  }
  if (account.syncLock === "none") {
    openPassphrase(false);
    return;
  }
  const form = $("#sync-unlock");
  form.hidden = false;
  say($("#sync-message"), `Enter your ${secretWord()} to turn on sync in this TizCat.`, true);
  form.password.focus();
}

function ago(time) {
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return new Date(time).toLocaleDateString();
}

async function refreshSync() {
  const status = $("#sync-status");
  const here = await services({ type: "tizcat.hello" });
  const on = $("#sync-on");
  const openSettings = $("#sync-open");
  const off = $("#sync-off");
  const unlockForm = $("#sync-unlock");
  for (const el of [on, openSettings, off, unlockForm, $("#sync-about"), $("#passphrase-form"), $("#passphrase-forgot")]) {
    el.hidden = true;
  }
  if (!here) {
    status.textContent = "Open this page in TizCat to sync your bookmarks and settings and to earn TizCat Rewards in it.";
    $("#sync-about").hidden = false;
    return;
  }
  if (here.linked && here.email && account && here.email !== account.email) {
    status.textContent = `This TizCat is signed in as ${here.email}. Sign it out first to use this account here.`;
    off.hidden = false;
    return;
  }
  if (here.linked) {
    const sync = here.sync || {};
    let text = "Sync is on in this TizCat.";
    if (sync.error) {
      text += ` ${sync.error}`;
    } else if (sync.lastSyncAt) {
      text += ` Last synced ${ago(sync.lastSyncAt)}.`;
    }
    status.textContent = text;
    openSettings.hidden = false;
    off.hidden = false;
    return;
  }
  status.textContent = "Sync is off in this TizCat.";
  $("#sync-about").hidden = false;
  on.hidden = false;
  const lock = account ? account.syncLock : "password";
  unlockForm.hidden = !!vaultKey || lock === "none";
  $("#passphrase-forgot").hidden = !!vaultKey || lock !== "passphrase";
}

function deviceName() {
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || "Windows";
  return `TizCat on ${platform}`;
}

async function turnOnSync() {
  const message = $("#sync-message");
  say(message, "");
  let key = vaultKey;
  if (!key && account.syncLock === "none") {
    openPassphrase(false);
    return;
  }
  if (!key) {
    // The page was reloaded since logging in, or the log-in was with a
    // provider: the password (or sync passphrase) unlocks the key again.
    const form = $("#sync-unlock");
    form.hidden = false;
    if (!form.password.value) {
      say(message, `Enter your ${secretWord()} to turn on sync.`);
      form.password.focus();
      return;
    }
    say(message, `Securing your ${secretWord()}...`, true);
    const keys = await accountKeys(form.password.value, account.email);
    const result = await call("POST", "/v1/account/unlock", { authKey: keys.authKey });
    if (!result.ok || !result.vaultKey) {
      say(message, problem(result));
      return;
    }
    key = await unwrapVaultKey(keys.wrapKey, result.vaultKey).catch(() => null);
    if (!key) {
      say(message, "Your sync key could not be unlocked. Please try again.");
      return;
    }
    vaultKey = key;
    form.reset();
  }
  say(message, "Turning on sync...", true);
  const made = await call("POST", "/v1/account/devices", { name: deviceName() });
  if (!made.ok) {
    say(message, problem(made));
    return;
  }
  const reply = await services({
    type: "tizcat.link", token: made.token, deviceId: made.device.id, email: account.email, vaultKey: key,
  });
  if (!reply || !reply.ok) {
    await call("DELETE", `/v1/account/devices/${made.device.id}`);
    say(message, "TizCat did not answer. Please try again.");
    return;
  }
  say(message, "Sync is on. Your bookmarks and settings are syncing now.", true);
  await Promise.all([refreshDevices(), refreshSync()]);
  // The first sync runs in TizCat; show what it saved once it is done.
  setTimeout(() => Promise.all([refreshSync(), refreshSynced()]), 4000);
}

async function signOutHere() {
  const here = await services({ type: "tizcat.hello" });
  if (here && here.deviceId) {
    await call("DELETE", `/v1/account/devices/${here.deviceId}`);
  }
  await services({ type: "tizcat.unlink" });
  say($("#sync-message"), "This TizCat is signed out. Your bookmarks and settings stay in it.", true);
  await Promise.all([refreshDevices(), refreshSync()]);
}

async function refreshSynced() {
  const list = $("#synced-list");
  const result = await call("GET", "/v1/account/sync");
  list.textContent = "";
  const kinds = result.ok ? result.collections : [];
  $("#synced-clear").hidden = !kinds.length;
  if (!kinds.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = result.ok ? "Nothing yet. Turn on sync in TizCat to start." : "Could not be read just now.";
    list.append(li);
    return;
  }
  for (const kind of kinds) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = KINDS[kind.name] || kind.name;
    const when = document.createElement("span");
    when.className = "muted";
    when.textContent = `updated ${ago(kind.updatedAt)}`;
    li.append(name, when);
    list.append(li);
  }
}

async function clearSynced() {
  if (!confirm("Delete your synced data from TizCat's servers? Your TizCat browsers keep theirs, and those still signed in upload it again.")) {
    return;
  }
  const result = await call("POST", "/v1/account/sync/clear");
  say($("#account-message"), result.ok ? "Your synced data was deleted from TizCat's servers." : problem(result), result.ok);
  await refreshSynced();
}

async function refreshDevices() {
  const list = $("#device-list");
  const result = await call("GET", "/v1/account/devices");
  list.textContent = "";
  if (!result.ok || !result.devices.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "None yet.";
    list.append(li);
    return;
  }
  const here = await services({ type: "tizcat.hello" });
  for (const device of result.devices) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    const thisOne = here && here.deviceId === device.id ? " (this one)" : "";
    name.textContent = `${device.name}${thisOne}, signed in ${new Date(device.linkedAt).toLocaleDateString()}`;
    const out = document.createElement("button");
    out.type = "button";
    out.className = "secondary";
    out.textContent = "Sign out";
    out.addEventListener("click", () => busy(out, async () => {
      await call("DELETE", `/v1/account/devices/${device.id}`);
      if (thisOne) {
        await services({ type: "tizcat.unlink" });
      }
      await Promise.all([refreshDevices(), refreshSync()]);
    }));
    li.append(name, out);
    list.append(li);
  }
}

async function changePassword(form) {
  if (!form.current.value) {
    say(form, "Please enter your current password.");
    return;
  }
  if (!checkNewPassword(form, form.password.value, form.password2.value)) {
    return;
  }
  say(form, "Securing your password...", true);
  const current = await accountKeys(form.current.value, account.email);
  const unlocked = await call("POST", "/v1/account/unlock", { authKey: current.authKey });
  if (!unlocked.ok) {
    say(form, problem(unlocked));
    return;
  }
  // The same sync key, locked again with the new password: nothing is lost.
  const key = unlocked.vaultKey
    ? await unwrapVaultKey(current.wrapKey, unlocked.vaultKey).catch(() => null)
    : null;
  const next = await accountKeys(form.password.value, account.email);
  const locked = await wrapVaultKey(next.wrapKey, key || newVaultKey());
  const result = await call("POST", "/v1/account/change-password",
    { authKey: current.authKey, newAuthKey: next.authKey, vaultKey: locked });
  if (!result.ok) {
    say(form, problem(result));
    return;
  }
  vaultKey = key || vaultKey;
  form.reset();
  say(form, "");
  form.hidden = true;
  $("#password-open").hidden = false;
  say($("#account-message"), "Your password is changed. Your TizCat browsers stay signed in.", true);
}

async function deleteAccount(form) {
  let body;
  if (account.password === false) {
    // No password: the email typed, and a recent sign-in (the server checks).
    if (!form.email.value.trim()) {
      say(form, "Type your email address to confirm.");
      return;
    }
    body = { email: form.email.value.trim() };
  } else {
    if (!form.password.value) {
      say(form, "Please enter your password.");
      return;
    }
    say(form, "Securing your password...", true);
    const keys = await accountKeys(form.password.value, account.email);
    body = { authKey: keys.authKey };
  }
  const result = await call("DELETE", "/v1/account/me", body);
  if (!result.ok) {
    say(form, problem(result));
    if (result.error && result.error.code === "sign_in_again") {
      showSignInAgain();
    }
    return;
  }
  const here = await services({ type: "tizcat.hello" });
  if (here && here.linked && here.email === account.email) {
    await services({ type: "tizcat.unlink" });
  }
  account = null;
  vaultKey = null;
  form.reset();
  location.hash = "#signup";
  show("signup");
}

// ---------------------------------------------------------------------------
// Start

function route() {
  if (account && !$("#view-account").hidden) {
    return;
  }
  const hash = location.hash;
  if (hash === "#signup") show("signup");
  else if (hash === "#forgot") show("forgot");
  else if (hash === "#check-email" && pendingEmail) show("check-email");
  else if (hash === "#reset" && resetToken) show("reset");
  else show("login");
}

function onSubmit(id, handler) {
  const form = $(id);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    busy($("button[type=submit]", form), () => handler(form));
  });
}

async function start() {
  checksReady = startChecks().catch(() => false);
  onSubmit("#login-form", login);
  onSubmit("#signup-form", signup);
  onSubmit("#forgot-form", forgot);
  onSubmit("#reset-form", reset);
  onSubmit("#password-form", changePassword);
  onSubmit("#delete-form", deleteAccount);
  $("#sync-unlock").addEventListener("submit", (e) => {
    e.preventDefault();
    busy($("#sync-on"), turnOnSync);
  });
  onSubmit("#passphrase-form", choosePassphrase);
  $(".cancel", $("#passphrase-form")).addEventListener("click", () => {
    $("#passphrase-form").reset();
    say($("#passphrase-form"), "");
    say($("#sync-message"), "");
    refreshSync();
  });
  $("#passphrase-reset").addEventListener("click", (e) => {
    e.preventDefault();
    openPassphrase(true);
  });
  for (const button of document.querySelectorAll(".show-password")) {
    button.addEventListener("click", () => {
      const input = $("input", button.parentElement);
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      button.textContent = showing ? "Show" : "Hide";
      button.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    });
  }
  $("#resend-button").addEventListener("click", (e) => busy(e.target, () => resend($("#login-form"), pendingEmail)));
  $("#check-resend").addEventListener("click", (e) => busy(e.target, () => resend($("#view-check-email"), pendingEmail)));
  $("#sync-on").addEventListener("click", (e) => busy(e.target, turnOnSync));
  $("#sync-off").addEventListener("click", (e) => busy(e.target, signOutHere));
  $("#sync-open").addEventListener("click", () => services({ type: "tizcat.openSync" }));
  $("#synced-clear").addEventListener("click", (e) => busy(e.target, clearSynced));
  $("#logout-button").addEventListener("click", (e) => busy(e.target, logout));
  for (const [openId, formId] of [["#password-open", "#password-form"], ["#delete-open", "#delete-form"]]) {
    $(openId).addEventListener("click", () => {
      $(formId).hidden = false;
      $(openId).hidden = true;
      $("input", $(formId)).focus();
    });
    $(".cancel", $(formId)).addEventListener("click", () => {
      $(formId).reset();
      say($(formId), "");
      $(formId).hidden = true;
      $(openId).hidden = false;
    });
  }
  window.addEventListener("hashchange", route);

  // Links from the emails: #verify=<token>, #reset=<token>&email=<address>.
  // The token is taken out of the address bar (and the history) at once.
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has("sync")) {
    wantSync = true;
    history.replaceState(null, "", "/#login");
  }
  // Back from Google, Microsoft or GitHub (the server says what happened).
  if (hash.get("oauth")) {
    oauthNote = { outcome: hash.get("oauth"), provider: hash.get("p") || "", then: hash.get("then") || "" };
    if (oauthNote.then === "sync") {
      wantSync = true;
    }
    history.replaceState(null, "", "/");
  }
  showProviders();
  if (hash.get("verify")) {
    const token = hash.get("verify");
    history.replaceState(null, "", "/#login");
    await confirmEmail(token);
    return;
  }
  if (hash.get("reset")) {
    resetToken = hash.get("reset");
    history.replaceState(null, "", "/#reset");
    const form = $("#reset-form");
    form.email.value = hash.get("email") || "";
    show("reset");
    (form.email.value ? form.password : form.email).focus();
    return;
  }

  const me = await call("GET", "/v1/account/me");
  if (me.ok) {
    await showAccount(me.account);
  } else {
    route();
    if (oauthNote) {
      notice(oauthMessage(oauthNote.outcome, oauthNote.provider)[0]);
      oauthNote = null;
    } else if (wantSync) {
      notice("Log in to sync this TizCat profile with your account.");
    }
  }
}

start();
