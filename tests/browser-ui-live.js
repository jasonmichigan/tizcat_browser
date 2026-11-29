// Live test of TizCat's own browser UI (patches 0008 and 0009), with a
// throwaway profile: TizCat:// addresses (shown, typed, copied, refused to web
// pages), Customize profile at TizCat://settings/ProfileCustomization, the
// Data collection page (all off), the profile menu's TizCat sign-in and sync
// button and "Privacy and data collection" row, no Google API keys bar, and
// Mode, theme color and avatar when adding a profile.
//   node tests\browser-ui-live.js
// It brings its own window to the front to type and copy in the address bar
// (and sends no keys unless that window is in front), so leave the computer
// alone for the minute it runs. Screenshots go to tests\out.
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const EXE = process.env.TIZCAT_EXE || "C:\\tizcat\\src\\out\\Release\\chrome.exe";
const PORT = 9481;
const OUT = path.join(__dirname, "out");
const PROFILE = path.join(process.env.LOCALAPPDATA, "Temp", "tizcat-ui-test");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function record(name, pass, detail = "") {
  results.push({ name, pass });
  console.log(`${pass ? "pass" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}

// A depth-first search through every shadow root for a selector.
const DEEP = `(function find(root, sel) {
  const hit = root.querySelector(sel);
  if (hit) return hit;
  for (const el of root.querySelectorAll("*")) {
    if (el.shadowRoot) { const r = find(el.shadowRoot, sel); if (r) return r; }
  }
  return null;
})`;

async function talk(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0;
  const waits = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
  };
  const cmd = (method, params) => new Promise((r) => {
    const id = ++seq;
    waits.set(id, r);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expression) => {
    const m = await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (m.result && m.result.exceptionDetails) {
      return { error: m.result.exceptionDetails.exception
        ? m.result.exceptionDetails.exception.description : m.result.exceptionDetails.text };
    }
    return m.result && m.result.result ? m.result.result.value : undefined;
  };
  return { cmd, evaluate, close: () => ws.close() };
}

const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();

async function root() {
  const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  return talk(v.webSocketDebuggerUrl);
}

async function attach(match, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const t = (await targets()).find(match);
    if (t && t.webSocketDebuggerUrl) {
      const page = await talk(t.webSocketDebuggerUrl);
      await page.cmd("Runtime.enable");
      return { page, target: t };
    }
    await sleep(500);
  }
  return { page: null, target: null };
}

async function waitFor(page, expression, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const v = await page.evaluate(expression);
    if (v && !v.error) return v;
    await sleep(500);
  }
  return null;
}

let child = null;
function ui(action, text = "") {
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(__dirname, "ui-helper.ps1"), "-Action", action, "-ProcessId", String(child.pid), "-Text", text],
  { encoding: "utf8", timeout: 60000 });
  return ((r.stdout || "") + (r.status ? " ERROR " + (r.stderr || "").split("\n")[0] : "")).trim();
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(PROFILE, { recursive: true, force: true });
  child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    "--no-first-run", "--no-default-browser-check", "--window-size=1200,900", "about:blank"], { stdio: "ignore" });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(500);
    try { up = (await targets()).length > 0; } catch { /* starting */ }
  }
  record("TizCat starts", up);
  await sleep(2500);
  const br = await root();
  const { page: tab, target: tabTarget } = await attach((t) => t.type === "page" && t.url === "about:blank");
  const go = async (url) => {
    await tab.cmd("Page.navigate", { url });
    await sleep(2500);
    return tab.evaluate("location.href");
  };

  // --- TizCat:// addresses
  let href = await go("tizcat://version");
  record("a TizCat:// address opens its page (chrome:// underneath)", href === "chrome://version/", href);
  record("the address bar shows TizCat://", ui("omnibox") === "TizCat://version", ui("omnibox"));

  href = await go("chrome://settings/manageProfile");
  record("Customize profile's old address leads to /ProfileCustomization", href === "chrome://settings/ProfileCustomization", href);
  const shown = ui("omnibox");
  record("the address bar shows TizCat://settings/ProfileCustomization", shown === "TizCat://settings/ProfileCustomization", shown);
  record("Customize profile is open there", !!(await waitFor(tab, `${DEEP}(document, "settings-manage-profile") && ${DEEP}(document, "settings-manage-profile").offsetParent !== null`)));

  let typed = ui("type", "TizCat://extensions");
  record("typing TizCat://extensions opens Extensions", typed === "TizCat://extensions" &&
    (await tab.evaluate("location.href")) === "chrome://extensions/", typed);
  typed = ui("type", "tizcat://settings/dataCollection");
  record("typing tizcat://settings/dataCollection opens it, shown as TizCat://", typed === "TizCat://settings/dataCollection", typed);
  const copied = ui("copy");
  record("copying the address gives TizCat://", copied === "TizCat://settings/dataCollection", copied);

  // --- The Data collection page
  const toggles = await waitFor(tab, `(() => {
    const ids = ["productAnalyticsToggle", "usagePingToggle", "crashReportsToggle", "searchSuggestToggle"];
    const els = ids.map((id) => ${DEEP}(document, "settings-data-collection-page #" + id) ||
      (${DEEP}(document, "settings-data-collection-page") && ${DEEP}(${DEEP}(document, "settings-data-collection-page").shadowRoot, "#" + id)));
    return els.every(Boolean) ? els.map((e) => e.checked) : null;
  })()`);
  record("Data collection: three TizCat switches off, search suggestions on",
    JSON.stringify(toggles) === JSON.stringify([false, false, false, true]), JSON.stringify(toggles));
  const prefs = await tab.evaluate(`Promise.all(["tizcat.data_collection.product_analytics", "tizcat.data_collection.usage_ping",
    "tizcat.data_collection.crash_reports", "url_keyed_anonymized_data_collection.enabled"]
    .map((k) => chrome.settingsPrivate.getPref(k).then((p) => p.value)))`);
  record("the switches are off underneath, and so is Make searches and browsing better",
    JSON.stringify(prefs) === JSON.stringify([false, false, false, false]), JSON.stringify(prefs));
  {
    const s = await tab.cmd("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, "ui-1-data-collection.png"), Buffer.from(s.result.data, "base64"));
  }

  href = await go("chrome://settings/privacy");
  const row = await waitFor(tab, `${DEEP}(document, "#dataCollectionLinkRow") ? true : null`);
  if (!row) console.log("  (privacy page:", href, ")");
  record("Privacy and security links to Data collection", !!row);

  // --- The list of TizCat's pages
  await go("chrome://chrome-urls");
  const list = await waitFor(tab, `(() => { const a = ${DEEP}(document, "chrome-urls-app");
    const t = a && a.shadowRoot && a.shadowRoot.textContent; return t && t.includes("settings") ? t : null; })()`);
  record("the page list reads TizCat://", !!list && list.includes("List of TizCat URLs") &&
    list.includes("TizCat://settings") && !list.includes("chrome://settings"));

  // --- A web page cannot open TizCat:// pages
  await go("data:text/html,<a id=a href='tizcat://settings'>settings</a>");
  await tab.evaluate("document.getElementById('a').click()");
  await sleep(2000);
  href = await tab.evaluate("location.href");
  // Chromium shows its "blocked" page (about:blank#blocked) or stays put.
  record("a web page's link to tizcat://settings is blocked", !href.startsWith("chrome:"), href.slice(0, 40));

  // --- The profile menu
  await go("about:blank");
  record("no Google API keys bar", !ui("names").includes("Google API keys"));
  const opened = ui("avatar");
  await sleep(1000);
  const names = ui("names");
  if (!names.includes("TizCat sign-in and sync")) {
    const seen = names.split(/\r?\n/).filter((n) => n.startsWith("Button") || n.startsWith("Text"));
    console.log("  (menu:", opened, "|", seen.slice(-25).join(" ; "), ")");
  }
  record("profile menu: TizCat sync line", names.includes("Sync this profile with your TizCat account"));
  record("profile menu: TizCat sign-in and sync button", names.includes("TizCat sign-in and sync"));
  record("profile menu: Privacy and data collection, no Google services settings",
    names.includes("Privacy and data collection") && !/Google services settings/i.test(names));
  ui("shot", path.join(OUT, "ui-2-profile-menu.png"));
  ui("invoke", "TizCat sign-in and sync");
  const account = await attach((t) => t.type === "page" && t.url.startsWith("https://account.tizcat.com/"), 30);
  record("the button opens TizCat's account page", !!account.page, account.target && account.target.url);
  if (account.page) {
    const note = await waitFor(account.page, `(() => { const n = document.getElementById("login-notice");
      return n && !n.hidden ? n.textContent : null; })()`, 20);
    record("the account page asks to log in to sync this profile", /sync this TizCat profile/.test(note || ""), note);
    account.page.close();
  }

  // --- Adding a profile: Mode, theme color and avatar up front
  ui("avatar");
  ui("invoke", "Add TizCat profile");
  const dlg = await attach((t) => t.url.startsWith("chrome://profile-customization"), 60);
  record("adding a profile opens its customization dialog", !!dlg.page, dlg.target && dlg.target.url);
  if (dlg.page) {
    const d = dlg.page;
    const parts = await waitFor(d, `(() => {
      const app = document.querySelector("profile-customization-app");
      const r = app && app.shadowRoot;
      if (!r) return null;
      const sel = r.querySelector("#inlineAvatarWrapper cr-profile-avatar-selector");
      const avatars = sel && sel.shadowRoot ? sel.shadowRoot.querySelectorAll("cr-button, button, .avatar").length : 0;
      return { mode: !!r.querySelector("customize-color-scheme-mode"), theme: !!r.querySelector("cr-theme-color-picker"),
        avatars, pencil: !!r.querySelector("#customizeAvatarIcon"), name: !!r.querySelector("#nameInput") };
    })()`);
    record("the dialog has name, Mode, theme colors and avatars", !!parts && parts.mode && parts.theme && parts.name &&
      parts.avatars > 10 && !parts.pencil, JSON.stringify(parts));
    const before = await d.evaluate(`document.querySelector("profile-customization-app").shadowRoot.querySelector("#avatar").src`);
    const darkClicked = await d.evaluate(`(() => {
      const m = document.querySelector("profile-customization-app").shadowRoot.querySelector("customize-color-scheme-mode");
      const seg = m.shadowRoot.querySelector("segmented-button");
      const opt = seg && [...seg.querySelectorAll("segmented-button-option"), ...(m.shadowRoot.querySelectorAll("segmented-button-option"))]
        .find((o) => o.getAttribute("name") === "darkMode");
      if (!opt) return false;
      opt.click();
      return true;
    })()`);
    await sleep(1500);
    const dark = await d.evaluate("matchMedia('(prefers-color-scheme: dark)').matches");
    record("choosing Dark makes the new profile dark", darkClicked === true && dark === true, `clicked ${darkClicked}, dark ${dark}`);
    await d.evaluate(`(() => {
      const sel = document.querySelector("profile-customization-app").shadowRoot.querySelector("#inlineAvatarWrapper cr-profile-avatar-selector");
      const items = sel.shadowRoot.querySelectorAll("cr-button, button");
      items[Math.min(5, items.length - 1)].click();
    })()`);
    await sleep(1500);
    const after = await d.evaluate(`document.querySelector("profile-customization-app").shadowRoot.querySelector("#avatar").src`);
    record("choosing an avatar applies it at once", !!after && after !== before);
    const s = await d.cmd("Page.captureScreenshot", { format: "png" });
    if (s.result) fs.writeFileSync(path.join(OUT, "ui-3-add-profile.png"), Buffer.from(s.result.data, "base64"));
  }

  br.close();
}

main().catch((e) => record("test ran to the end", false, e && e.stack ? e.stack.split("\n")[0] : String(e)))
  .finally(async () => {
    try {
      const b = await root();
      await b.cmd("Browser.close");
      b.close();
    } catch { /* closed */ }
    await sleep(2500);
    try { process.kill(child.pid); } catch { /* closed */ }
    await sleep(1000);
    fs.rmSync(PROFILE, { recursive: true, force: true });
    const failed = results.filter((r) => !r.pass).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
