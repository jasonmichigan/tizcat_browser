// tizcat-admin: the staff page at admin.tizcat.com ("who signed up").
//
// Locked twice: Cloudflare Access lets only the staff emails in its policy
// through, after a one-time code by email; then this Worker checks Access's
// signed token and its own staff list again (src\access.js). Anything else
// gets "This page is for TizCat staff".
//
// Pages (plain HTML, no scripts):
//   GET  /                         numbers: accounts, confirmations, active, sign-ups per day
//   GET  /users                    accounts, with search, filters, sorting and pages
//   GET  /users.csv                the same list as a CSV file (recorded in the staff log)
//   GET  /users/<id>               one account: browsers, sessions, sync, staff actions
//   POST /users/<id>/<action>      resend | signout | suspend | unsuspend | delete
//   GET  /log                      every staff action, newest first
// Reads the accounts database directly (tizcat-accounts); every change goes
// through tizcat-account (service binding ACCOUNT), which owns the account
// rules and the emails. Each change is recorded with the staff email.
// Never shown: passwords (not stored), password verifiers, sync keys,
// tokens, and synced data (locked on each person's computer).
import { SECURITY_HEADERS } from "../../shared/http.js";
import { randomToken } from "../../shared/crypto.js";
import { staffFor } from "./access.js";
import { CSS, chart, dayOf, esc, page, plural, statusOf, tag, when } from "./views.js";

// The sign-in providers (servers\account\src\oauth.js).
const PROVIDERS = { google: "Google", microsoft: "Microsoft", github: "GitHub", linkedin: "LinkedIn", facebook: "Facebook" };

export const VERSION = "0.1.0";
export const HOST = "admin.tizcat.com";
const ORIGIN = `https://${HOST}`;
const PAGE_SIZE = 50;
const CSV_LIMIT = 20_000;
const DAY_MS = 86400_000;

const POLICY = [
  "default-src 'none'",
  "style-src 'self'",
  "img-src 'self' data:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.hostname !== HOST) {
      return text(404, "Not found.");
    }
    const who = await staffFor(request, env);
    if (!who.email) {
      console.warn("admin: refused", who.fail);
      return text(403, "This page is for TizCat staff.");
    }
    try {
      return await route(request, url, env, who.email);
    } catch (e) {
      console.error("admin", e && e.stack ? e.stack : e);
      return text(500, "Something went wrong. Please try again.");
    }
  },
};

async function route(request, url, env, staff) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "GET") {
    if (path === "/admin.css") {
      return respond(CSS, 200, "text/css; charset=utf-8", { "cache-control": "private, max-age=3600" });
    }
    if (path === "/") {
      return html(await overview(env, staff, url));
    }
    if (path === "/users") {
      return html(await usersPage(env, staff, url));
    }
    if (path === "/users.csv") {
      return usersCsv(env, staff, url);
    }
    if (path === "/log") {
      return html(await logPage(env, staff));
    }
    const one = path.match(/^\/users\/(u_[A-Za-z0-9_-]{8,40})$/);
    if (one) {
      return html(await userPage(env, staff, url, one[1]));
    }
  }
  if (request.method === "POST") {
    const act = path.match(/^\/users\/(u_[A-Za-z0-9_-]{8,40})\/(resend|signout|suspend|unsuspend|delete)$/);
    if (act) {
      return action(request, env, staff, act[1], act[2]);
    }
  }
  return text(404, "Not found.");
}

// ---------------------------------------------------------------------------
// Overview

async function overview(env, staff, url) {
  const now = Date.now();
  const totals = await env.DB.prepare(
    "SELECT COUNT(*) AS total, " +
    "COALESCE(SUM(CASE WHEN email_verified = 1 THEN 1 ELSE 0 END), 0) AS confirmed, " +
    "COALESCE(SUM(CASE WHEN suspended_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS suspended, " +
    "COALESCE(SUM(CASE WHEN created_at > ?1 THEN 1 ELSE 0 END), 0) AS new7, " +
    "COALESCE(SUM(CASE WHEN created_at > ?2 THEN 1 ELSE 0 END), 0) AS new30, " +
    "COALESCE(SUM(CASE WHEN created_at > ?2 AND email_verified = 1 THEN 1 ELSE 0 END), 0) AS confirmed30 " +
    "FROM users",
  ).bind(now - 7 * DAY_MS, now - 30 * DAY_MS).first();
  const active = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM (" +
    "SELECT user_id FROM devices WHERE revoked_at IS NULL AND last_seen_at > ?1 " +
    "UNION SELECT user_id FROM sessions WHERE created_at > ?1 " +
    "UNION SELECT user_id FROM known_browsers WHERE created_at > ?1)",
  ).bind(now - 7 * DAY_MS).first();
  const linked = await env.DB.prepare(
    "SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS accounts FROM devices WHERE revoked_at IS NULL",
  ).first();
  // Ways to sign in: a password (accounts made with a provider have none,
  // kdf 'none') and each provider. An account can have several.
  const withPassword = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE kdf != 'none'").first();
  const byProvider = await env.DB.prepare(
    "SELECT provider, COUNT(*) AS n FROM identities GROUP BY provider").all();
  const providerCount = (p) => (byProvider.results.find((r) => r.provider === p) || { n: 0 }).n;
  const recent = await env.DB.prepare(
    "SELECT created_at FROM users WHERE created_at > ?1 ORDER BY created_at LIMIT 20000",
  ).bind(now - 31 * DAY_MS).all();

  // Sign-ups per day for the last 30 days (US Eastern days).
  const counts = new Map();
  for (const r of recent.results) {
    const d = dayOf(r.created_at);
    counts.set(d, (counts.get(d) || 0) + 1);
  }
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = dayOf(now - i * DAY_MS);
    if (!days.length || days[days.length - 1].day !== d) {
      days.push({ day: d, n: counts.get(d) || 0 });
    }
  }

  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "none yet");
  const card = (n, label, href) =>
    `<div class="card"><div class="n">${href ? `<a href="${href}">${n}</a>` : n}</div><div class="l">${label}</div></div>`;
  const body = `<h1>Overview</h1>
<div class="cards">
${card(totals.total, "accounts", "/users")}
${card(totals.confirmed, "confirmed", "/users?status=confirmed")}
${card(totals.total - totals.confirmed, "waiting for confirmation", "/users?status=waiting")}
${card(totals.suspended, "suspended", "/users?status=suspended")}
${card(active.n, "active in the last 7 days")}
${card(totals.new7, "new in the last 7 days", "/users?joined=7")}
${card(totals.new30, "new in the last 30 days", "/users?joined=30")}
${card(linked.n, `linked TizCat browsers, on ${plural(linked.accounts, "account")}`)}
</div>
<div class="panel">
<h2>Sign-ups per day, last 30 days</h2>
${chart(days)}
<p class="note">Confirmation rate: ${pct(totals.confirmed, totals.total)} of all accounts;
${pct(totals.confirmed30, totals.new30)} of the last 30 days' sign-ups (a link lasts 48 hours).
Active means a log-in on account.tizcat.com or a TizCat browser syncing.</p>
</div>
<div class="panel">
<h2>How people sign in</h2>
<div class="wrap"><table>
<tr><th>Method</th><th>Accounts</th></tr>
<tr><td>Email and password</td><td>${withPassword.n}</td></tr>
${Object.entries(PROVIDERS).map(([p, name]) => `<tr><td>${name}</td><td>${providerCount(p)}</td></tr>`).join("")}
</table></div>
<p class="note">An account can have several ways to sign in, so these can add up to more than the accounts.</p>
</div>`;
  return page({ title: "Overview", staff, current: "overview", body, flash: flashFor(url) });
}

// ---------------------------------------------------------------------------
// The accounts list

const STATUS = {
  all: "",
  confirmed: "u.email_verified = 1 AND u.suspended_at IS NULL",
  waiting: "u.email_verified = 0",
  suspended: "u.suspended_at IS NOT NULL",
};
const JOINED = { all: 0, 7: 7, 30: 30, 90: 90, 365: 365 };
const SORTS = {
  newest: "u.created_at DESC",
  oldest: "u.created_at ASC",
  email: "u.email ASC",
  active: "last_active DESC, u.created_at DESC",
};

export function listFilters(url) {
  const p = url.searchParams;
  const pick = (name, table, fallback) => (Object.hasOwn(table, p.get(name) || "") ? p.get(name) : fallback);
  const pageNo = Math.min(1000, Math.max(1, parseInt(p.get("page") || "1", 10) || 1));
  return {
    q: (p.get("q") || "").trim().toLowerCase().slice(0, 200),
    status: pick("status", STATUS, "all"),
    joined: pick("joined", JOINED, "all"),
    sort: pick("sort", SORTS, "newest"),
    page: pageNo,
  };
}

function whereFor(f, now) {
  const where = [];
  const binds = [];
  if (f.q) {
    where.push("(u.email LIKE ? ESCAPE '\\' OR u.id = ?)");
    binds.push(`%${f.q.replace(/[\\%_]/g, (c) => "\\" + c)}%`, f.q);
  }
  if (STATUS[f.status]) {
    where.push(STATUS[f.status]);
  }
  if (JOINED[f.joined]) {
    where.push("u.created_at > ?");
    binds.push(now - JOINED[f.joined] * DAY_MS);
  }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", binds };
}

const LIST_COLUMNS =
  "u.id, u.email, u.email_verified, u.created_at, u.verified_at, u.suspended_at, " +
  "(SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id AND d.revoked_at IS NULL) AS browsers, " +
  "MAX(COALESCE((SELECT MAX(d.last_seen_at) FROM devices d WHERE d.user_id = u.id), 0), " +
  "COALESCE((SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id), 0), " +
  "COALESCE((SELECT MAX(k.created_at) FROM known_browsers k WHERE k.user_id = u.id), 0)) AS last_active";

async function listAccounts(env, f, limit, offset) {
  const where = whereFor(f, Date.now());
  const rows = await env.DB.prepare(
    `SELECT ${LIST_COLUMNS} FROM users u ${where.sql} ORDER BY ${SORTS[f.sort]} LIMIT ? OFFSET ?`,
  ).bind(...where.binds, limit, offset).all();
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users u ${where.sql}`).bind(...where.binds).first();
  return { rows: rows.results, total: count.n };
}

function queryString(f, extra = {}) {
  const out = new URLSearchParams();
  const all = { q: f.q, status: f.status, joined: f.joined, sort: f.sort, ...extra };
  const plain = { q: "", status: "all", joined: "all", sort: "newest", page: 1 };
  for (const [k, v] of Object.entries(all)) {
    if (v !== undefined && String(v) !== String(plain[k])) {
      out.set(k, String(v));
    }
  }
  const s = out.toString();
  return s ? `?${s}` : "";
}

async function usersPage(env, staff, url) {
  const f = listFilters(url);
  const { rows, total } = await listAccounts(env, f, PAGE_SIZE, (f.page - 1) * PAGE_SIZE);
  const option = (value, label, current) =>
    `<option value="${value}"${String(current) === String(value) ? " selected" : ""}>${label}</option>`;
  const lines = rows.map((u) => `<tr>
<td><a href="/users/${esc(u.id)}">${esc(u.email)}</a></td>
<td>${tag(u)}</td>
<td>${esc(when(u.created_at))}</td>
<td>${esc(when(u.last_active))}</td>
<td>${u.browsers}</td>
<td>Email and password</td>
</tr>`).join("");
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pager = `<div class="pager">
${f.page > 1 ? `<a class="btn plain" href="/users${queryString(f, { page: f.page - 1 })}">Previous</a>` : ""}
<span class="note">Page ${f.page} of ${pages} &middot; ${plural(total, "account")}</span>
${f.page < pages ? `<a class="btn plain" href="/users${queryString(f, { page: f.page + 1 })}">Next</a>` : ""}
<a class="btn plain" href="/users.csv${queryString({ ...f, page: 1 })}">Download as CSV</a>
</div>`;
  const body = `<h1>Accounts</h1>
<form class="filters" method="get" action="/users">
<label>Search<input type="search" name="q" value="${esc(f.q)}" placeholder="Email or account ID"></label>
<label>Status<select name="status">${option("all", "All", f.status)}${option("confirmed", "Confirmed", f.status)}${option("waiting", "Waiting for confirmation", f.status)}${option("suspended", "Suspended", f.status)}</select></label>
<label>Signed up<select name="joined">${option("all", "Any time", f.joined)}${option(7, "Last 7 days", f.joined)}${option(30, "Last 30 days", f.joined)}${option(90, "Last 90 days", f.joined)}${option(365, "Last year", f.joined)}</select></label>
<label>Sort<select name="sort">${option("newest", "Newest first", f.sort)}${option("oldest", "Oldest first", f.sort)}${option("email", "Email A to Z", f.sort)}${option("active", "Recently active", f.sort)}</select></label>
<button type="submit">Show</button>
${queryString(f) ? '<a class="btn plain" href="/users">Clear</a>' : ""}
</form>
<div class="wrap"><table>
<tr><th>Email</th><th>Status</th><th>Signed up</th><th>Last active</th><th>TizCat browsers</th><th>Sign-in</th></tr>
${lines || '<tr><td colspan="6">No accounts match.</td></tr>'}
</table></div>
${pager}`;
  return page({ title: "Accounts", staff, current: "users", body, flash: flashFor(url) });
}

// A CSV cell: quoted, and never read as a formula by a spreadsheet.
export function csvCell(value) {
  let s = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

async function usersCsv(env, staff, url) {
  const f = listFilters(url);
  const { rows } = await listAccounts(env, f, CSV_LIMIT, 0);
  const iso = (ms) => (ms ? new Date(ms).toISOString() : "");
  const lines = [["account_id", "email", "status", "signed_up_utc", "confirmed_utc", "last_active_utc", "tizcat_browsers", "sign_in"]];
  for (const u of rows) {
    lines.push([u.id, u.email, statusOf(u).label, iso(u.created_at), iso(u.verified_at), iso(u.last_active),
      u.browsers, "email and password"]);
  }
  const body = "﻿" + lines.map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const filters = queryString({ ...f, page: 1 }).slice(1);
  await record(env, staff, "export", null, `${plural(rows.length, "account")}${filters ? ` (${filters})` : ""}`);
  return respond(body, 200, "text/csv; charset=utf-8", {
    "content-disposition": `attachment; filename="tizcat-accounts-${dayOf(Date.now())}.csv"`,
  });
}

// ---------------------------------------------------------------------------
// One account

async function userPage(env, staff, url, id) {
  const user = await env.DB.prepare(
    "SELECT id, email, email_verified, created_at, verified_at, password_changed_at, updated_at, suspended_at, " +
    "kdf, sync_verifier FROM users WHERE id = ?1",
  ).bind(id).first();
  if (!user) {
    return page({
      title: "No such account", staff, current: "users",
      body: '<h1>No such account</h1><p><a href="/users">Back to the accounts</a></p>',
    });
  }
  const now = Date.now();
  const [devices, sessions, known, links, actions, identities] = await env.DB.batch([
    env.DB.prepare(
      "SELECT id, name, created_at, last_seen_at, revoked_at FROM devices WHERE user_id = ?1 " +
      "ORDER BY revoked_at IS NOT NULL, created_at DESC LIMIT 50").bind(id),
    env.DB.prepare(
      "SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM sessions WHERE user_id = ?1 AND expires_at > ?2")
      .bind(id, now),
    env.DB.prepare(
      "SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM known_browsers WHERE user_id = ?1 AND expires_at > ?2")
      .bind(id, now),
    env.DB.prepare(
      "SELECT kind, COUNT(*) AS n, MAX(created_at) AS latest FROM email_tokens " +
      "WHERE user_id = ?1 AND used_at IS NULL AND expires_at > ?2 GROUP BY kind").bind(id, now),
    env.DB.prepare(
      "SELECT at, staff, action, detail FROM admin_actions WHERE user_id = ?1 ORDER BY at DESC LIMIT 50").bind(id),
    env.DB.prepare(
      "SELECT provider, email, created_at, last_used_at FROM identities WHERE user_id = ?1 ORDER BY created_at").bind(id),
  ]);
  // Its ways to sign in. The provider's own ID for the person is not shown.
  const ways = [
    ...(user.kdf !== "none" ? ["Email and password"] : []),
    ...identities.results.map((i) => `${PROVIDERS[i.provider] || i.provider}${i.email ? ` (${i.email})` : ""}, ` +
      `added ${when(i.created_at)}, last used ${when(i.last_used_at)}`),
  ];
  let synced = null;
  try {
    synced = await env.SYNC.summary(id);
  } catch (e) {
    console.error("admin: sync summary", e && e.message);
  }

  const lastLogin = Math.max(sessions.results[0].latest || 0, known.results[0].latest || 0);
  const linkText = links.results.length
    ? links.results.map((l) => `${l.kind === "verify" ? "confirmation" : "password reset"} link sent ${when(l.latest)}`).join("; ")
    : "none waiting";
  const browserRows = devices.results.map((d) => `<tr>
<td>${esc(d.name)}</td><td>${esc(when(d.created_at))}</td><td>${esc(when(d.last_seen_at))}</td>
<td>${d.revoked_at ? `signed out ${esc(when(d.revoked_at))}` : '<span class="tag ok">linked</span>'}</td></tr>`).join("");
  const syncRows = synced && synced.collections && synced.collections.length
    ? synced.collections.map((c) => `<tr><td>${esc(c.name)}</td><td>${(c.size / 1024).toFixed(1)} KB</td><td>${esc(when(c.updatedAt))}</td></tr>`).join("")
    : `<tr><td colspan="3">${synced ? "Nothing synced." : "Could not ask the sync server just now."}</td></tr>`;
  const actionRows = actions.results.map((a) => `<tr><td>${esc(when(a.at))}</td><td>${esc(a.staff)}</td>
<td>${esc(ACTION_LABEL[a.action] || a.action)}</td><td>${esc(a.detail || "")}</td></tr>`).join("");

  const form = (act, title, text, button, extra = "", cls = "") => `<form method="post" action="/users/${esc(id)}/${act}">
<strong>${title}</strong><p>${text}</p>${extra}<button type="submit"${cls ? ` class="${cls}"` : ""}>${button}</button></form>`;
  const forms = [
    user.email_verified ? "" : form("resend", "Send the confirmation link again",
      "A new link (48 hours) goes to the address. At most 5 an hour.", "Send the link"),
    form("signout", "Sign out everywhere",
      "Ends every log-in on account.tizcat.com, forgets remembered browsers and signs out every linked TizCat browser. Synced data stays.",
      "Sign out everywhere", "", "plain"),
    user.suspended_at
      ? form("unsuspend", "Lift the suspension", "The person can log in again. Their TizCat browsers link again with Turn on sync.", "Lift the suspension", "", "plain")
      : form("suspend", "Suspend", "The account cannot log in and is signed out everywhere. Nothing is deleted; you can lift it later.", "Suspend", "", "plain"),
    form("delete", "Delete the account",
      "Deletes the account, its sessions, linked browsers, synced data and Rewards points. This cannot be undone.",
      "Delete for good", `<label>Type the account's email to confirm<input name="confirm" autocomplete="off" required></label>`, "danger"),
  ].join("");

  const body = `<p><a href="/users">&larr; Accounts</a></p>
<h1>${esc(user.email)} ${tag(user)}</h1>
<div class="panel"><dl>
<dt>Account ID</dt><dd>${esc(user.id)}</dd>
<dt>Signed up</dt><dd>${esc(when(user.created_at))}</dd>
<dt>Email confirmed</dt><dd>${user.email_verified ? esc(when(user.verified_at)) : "not yet"}</dd>
<dt>Ways to sign in</dt><dd>${ways.length ? ways.map(esc).join("<br>") : "none"}</dd>
${user.kdf === "none" ? `<dt>Sync locked with</dt><dd>${user.sync_verifier ? "a sync passphrase" : "nothing yet (no passphrase chosen)"}</dd>` : ""}
<dt>Last log-in on the website</dt><dd>${esc(when(lastLogin))}</dd>
<dt>Logged in now</dt><dd>${plural(sessions.results[0].n, "session")}; ${plural(known.results[0].n, "remembered browser")}</dd>
<dt>Password last changed</dt><dd>${esc(when(user.password_changed_at))}</dd>
<dt>Email links</dt><dd>${esc(linkText)}</dd>
${user.suspended_at ? `<dt>Suspended</dt><dd>${esc(when(user.suspended_at))}</dd>` : ""}
</dl></div>
<h2>TizCat browsers</h2>
<div class="wrap"><table><tr><th>Name</th><th>Linked</th><th>Last seen</th><th>State</th></tr>
${browserRows || '<tr><td colspan="4">None linked.</td></tr>'}</table></div>
<h2>Synced data</h2>
<p class="note">Sizes only: the data itself is encrypted on the person's computer.</p>
<div class="wrap"><table><tr><th>Kind</th><th>Size</th><th>Updated</th></tr>${syncRows}</table></div>
<h2>Actions</h2>
<div class="actions">${forms}</div>
<h2>Staff actions on this account</h2>
<div class="wrap"><table><tr><th>When</th><th>Who</th><th>What</th><th>Result</th></tr>
${actionRows || '<tr><td colspan="4">None yet.</td></tr>'}</table></div>`;
  return page({ title: user.email, staff, current: "users", body, flash: flashFor(url) });
}

// ---------------------------------------------------------------------------
// Actions

const ACTION_LABEL = {
  resend: "Sent the confirmation link again",
  signout: "Signed out everywhere",
  suspend: "Suspended",
  unsuspend: "Lifted the suspension",
  delete: "Deleted the account",
  export: "Downloaded the accounts list",
};

const FLASH = {
  resend: "A new confirmation link was sent.",
  signout: "Signed out everywhere.",
  suspend: "Suspended, and signed out everywhere.",
  unsuspend: "The suspension is lifted: the person can log in again.",
  deleted: "The account was deleted.",
  confirm: "Not deleted: type the account's email exactly to confirm.",
  failed: "Not done. The reason is in the staff actions below.",
  missing: "There is no such account.",
};

function flashFor(url) {
  const key = url.searchParams.get("done") || "";
  return Object.hasOwn(FLASH, key)
    ? { text: FLASH[key], bad: ["confirm", "failed", "missing"].includes(key) }
    : null;
}

// Forms must come from this site's own pages (Access's cookie would
// otherwise ride along on a form posted from somewhere else).
function sameSite(request) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  return origin === ORIGIN && (!site || site === "same-origin");
}

async function action(request, env, staff, id, act) {
  if (!sameSite(request)) {
    return text(403, "Use the buttons on admin.tizcat.com.");
  }
  const form = await request.formData();
  const user = await env.DB.prepare("SELECT id, email FROM users WHERE id = ?1").bind(id).first();
  if (!user) {
    return redirect("/users?done=missing");
  }
  let result;
  if (act === "resend") {
    result = await env.ACCOUNT.adminResend(id);
  } else if (act === "signout") {
    result = await env.ACCOUNT.adminSignOut(id);
  } else if (act === "suspend" || act === "unsuspend") {
    result = await env.ACCOUNT.adminSuspend(id, act === "suspend");
  } else {
    if (String(form.get("confirm") || "").trim().toLowerCase() !== user.email) {
      return redirect(`/users/${id}?done=confirm`);
    }
    result = await env.ACCOUNT.adminDelete(id);
  }
  await record(env, staff, act, user, result && result.ok ? detailOf(act, result) : `not done: ${(result && result.reason) || "no answer"}`);
  if (!result || !result.ok) {
    return redirect(`/users/${id}?done=failed`);
  }
  return redirect(act === "delete" ? "/users?done=deleted" : `/users/${id}?done=${act}`);
}

function detailOf(act, r) {
  if (act === "signout" || (act === "suspend" && r.changed)) {
    return `ended ${plural(r.sessions || 0, "session")}, forgot ${plural(r.browsers || 0, "remembered browser")}, ` +
      `signed out ${plural(r.devices || 0, "TizCat browser")}`;
  }
  if ((act === "suspend" || act === "unsuspend") && !r.changed) {
    return act === "suspend" ? "was already suspended" : "was not suspended";
  }
  return "done";
}

async function record(env, staff, act, user, detail) {
  await env.DB.prepare(
    "INSERT INTO admin_actions (id, at, staff, action, user_id, user_email, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
  ).bind("a_" + randomToken(12), Date.now(), staff, act, user ? user.id : null, user ? user.email : null, detail).run();
}

// ---------------------------------------------------------------------------
// The staff log

async function logPage(env, staff) {
  const rows = await env.DB.prepare(
    "SELECT a.at, a.staff, a.action, a.user_id, a.user_email, a.detail, u.id AS still FROM admin_actions a " +
    "LEFT JOIN users u ON u.id = a.user_id ORDER BY a.at DESC LIMIT 200",
  ).all();
  const lines = rows.results.map((a) => `<tr><td>${esc(when(a.at))}</td><td>${esc(a.staff)}</td>
<td>${esc(ACTION_LABEL[a.action] || a.action)}</td>
<td>${a.still ? `<a href="/users/${esc(a.user_id)}">${esc(a.user_email)}</a>` : esc(a.user_email || "")}</td>
<td>${esc(a.detail || "")}</td></tr>`).join("");
  const body = `<h1>Staff log</h1>
<p class="note">Every change made here and every download of the accounts list, newest first (the last 200).</p>
<div class="wrap"><table><tr><th>When</th><th>Who</th><th>What</th><th>Account</th><th>Result</th></tr>
${lines || '<tr><td colspan="5">Nothing yet.</td></tr>'}</table></div>`;
  return page({ title: "Staff log", staff, current: "log", body });
}

// ---------------------------------------------------------------------------
// Answers

function respond(body, status, type, extra = {}) {
  const headers = new Headers({
    "content-type": type,
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    "content-security-policy": POLICY,
    ...SECURITY_HEADERS,
    ...extra,
  });
  return new Response(body, { status, headers });
}

function html(body) {
  return respond(body, 200, "text/html; charset=utf-8");
}

function text(status, message) {
  return respond(message, status, "text/plain; charset=utf-8");
}

function redirect(path) {
  return respond("", 303, "text/plain; charset=utf-8", { location: path });
}
