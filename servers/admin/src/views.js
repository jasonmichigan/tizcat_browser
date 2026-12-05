// The admin page's look: one stylesheet, the frame around every page, and
// small helpers. Plain HTML forms, no scripts (the content security policy
// allows none).

export const ZONE = "America/New_York";

export const CSS = `
:root{--bg:#f6f5f2;--card:#fff;--ink:#1f2937;--muted:#6b7280;--line:#e5e7eb;--brand:#b45309;
--brand-ink:#fff;--ok:#047857;--warn:#b45309;--bad:#b91c1c;--soft:#fef3c7;--bar:#d97706}
@media (prefers-color-scheme:dark){:root{--bg:#111315;--card:#1b1e21;--ink:#e5e7eb;--muted:#9ca3af;
--line:#2f343a;--brand:#f59e0b;--brand-ink:#111315;--ok:#34d399;--warn:#fbbf24;--bad:#f87171;--soft:#3a2f12;--bar:#f59e0b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--brand)}
header{background:var(--card);border-bottom:1px solid var(--line)}
.bar{max-width:1180px;margin:0 auto;padding:12px 16px;display:flex;gap:20px;align-items:center;flex-wrap:wrap}
.logo{font-weight:700;color:var(--ink);text-decoration:none}
nav{display:flex;gap:14px;flex:1}
nav a{text-decoration:none;color:var(--muted);padding:4px 2px;border-bottom:2px solid transparent}
nav a.on{color:var(--ink);border-bottom-color:var(--brand)}
.who{color:var(--muted);font-size:13px}
main{max-width:1180px;margin:0 auto;padding:20px 16px 48px}
h1{font-size:22px;margin:4px 0 16px}
h2{font-size:16px;margin:24px 0 10px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.card .n{font-size:26px;font-weight:700}
.card .l{color:var(--muted);font-size:13px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-top:12px}
.note{color:var(--muted);font-size:13px}
.flash{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin-bottom:14px}
.flash.bad{border-color:var(--bad)}
table{width:100%;border-collapse:collapse;background:var(--card)}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);font-weight:600}
.wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px}
.wrap table{border:0}
tr:last-child td{border-bottom:0}
.tag{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;border:1px solid var(--line)}
.tag.ok{color:var(--ok);border-color:var(--ok)}
.tag.warn{color:var(--warn);border-color:var(--warn)}
.tag.bad{color:var(--bad);border-color:var(--bad)}
form.filters{display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:12px}
label{display:flex;flex-direction:column;font-size:12px;color:var(--muted);gap:3px}
input,select,button{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)}
input[type=search]{min-width:240px}
button,.btn{background:var(--brand);color:var(--brand-ink);border-color:var(--brand);cursor:pointer;text-decoration:none;display:inline-block;padding:6px 12px;border-radius:8px;font-size:14px}
.btn.plain,button.plain{background:var(--card);color:var(--ink);border:1px solid var(--line)}
button.danger{background:var(--bad);border-color:var(--bad);color:#fff}
.actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.actions form{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:8px}
.actions p{margin:0;font-size:13px;color:var(--muted)}
dl{display:grid;grid-template-columns:200px 1fr;gap:6px 16px;margin:0}
dt{color:var(--muted)}dd{margin:0;word-break:break-all}
.pager{display:flex;gap:10px;align-items:center;margin-top:12px}
svg.chart{width:100%;height:auto;display:block}
svg.chart rect{fill:var(--bar)}
svg.chart text{fill:var(--muted);font-size:11px}
svg.chart line{stroke:var(--line)}
@media (max-width:640px){dl{grid-template-columns:1fr}dt{margin-top:6px}input[type=search]{min-width:0;width:100%}}
`;

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

const TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONE, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export function when(ms) {
  return ms ? TIME.format(new Date(ms)) : "never";
}

// "2026-12-05" in US Eastern time.
export function dayOf(ms) {
  return DAY.format(new Date(ms));
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function statusOf(user) {
  if (user.suspended_at) {
    return { label: "Suspended", cls: "bad" };
  }
  return user.email_verified ? { label: "Confirmed", cls: "ok" } : { label: "Waiting for confirmation", cls: "warn" };
}

export function tag(user) {
  const s = statusOf(user);
  return `<span class="tag ${s.cls}">${s.label}</span>`;
}

// The frame around every page.
export function page({ title, staff, current, body, flash }) {
  const link = (href, label, key) =>
    `<a href="${href}"${current === key ? ' class="on"' : ""}>${label}</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)} - TizCat admin</title>
<link rel="stylesheet" href="/admin.css">
</head><body>
<header><div class="bar">
<a class="logo" href="/">TizCat admin</a>
<nav>${link("/", "Overview", "overview")}${link("/users", "Accounts", "users")}${link("/log", "Staff log", "log")}</nav>
<span class="who">${esc(staff)} &middot; <a href="/cdn-cgi/access/logout">Sign out</a></span>
</div></header>
<main>
${flash ? `<div class="flash${flash.bad ? " bad" : ""}">${esc(flash.text)}</div>` : ""}
${body}
<p class="note">Times are US Eastern. Passwords are never stored, and synced data is locked on each person's computer: neither can be shown here.</p>
</main></body></html>`;
}

// Bars for one count per day (oldest first): [{day: "2026-12-05", n}].
export function chart(days) {
  const width = 900;
  const height = 160;
  const top = 14;
  const bottom = 22;
  const max = Math.max(1, ...days.map((d) => d.n));
  const step = width / days.length;
  const bars = days.map((d, i) => {
    const h = Math.round(((height - top - bottom) * d.n) / max);
    const x = Math.round(i * step + 2);
    const y = height - bottom - h;
    return `<rect x="${x}" y="${y}" width="${Math.max(2, Math.round(step - 4))}" height="${h}"><title>${esc(d.day)}: ${d.n}</title></rect>`;
  }).join("");
  const first = days[0] ? days[0].day : "";
  const last = days.length ? days[days.length - 1].day : "";
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Sign-ups per day">
<line x1="0" y1="${height - bottom}" x2="${width}" y2="${height - bottom}"></line>
${bars}
<text x="0" y="${height - 6}">${esc(first)}</text>
<text x="${width}" y="${height - 6}" text-anchor="end">${esc(last)}</text>
<text x="0" y="11">most in a day: ${max}</text>
</svg>`;
}
