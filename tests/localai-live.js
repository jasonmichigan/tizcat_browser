// Yuzal's local AI, end to end, in a real TizCat: the panel asks to check the
// PC, the helper checks it, Yuzal suggests a model, installs one, starts it,
// and answers a question about a page with it.
//
//   node tizcat/tests/localai-live.js
//
// Nothing of yours is touched: TizCat runs on a throwaway profile, and the
// helper works in a throwaway folder (TIZCAT_LOCALAI_ROOT, passed down by
// TizCat to the helper it starts) with a test catalog served from this
// machine (TIZCAT_LOCALAI_CATALOG / TIZCAT_LOCALAI_ALLOW). The test catalog
// is TizCat's real one, except that Qwen3.5 0.8B (the smallest) and the
// engine point at the files in the staging folder, split into small parts,
// so the install runs the real download, check, join and start path in
// about a minute. Needs C:\tizcat-models-staging (localai\README.md).
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9446;
const CDP = "http://127.0.0.1:" + PORT;
const YUZAL = path.resolve(__dirname, "..", "yuzal");
const YUZAL_ID = "djfdkjchianaecdfdcafangjiggdlhon";
const JIB = process.env.TIZCAT_EXE || "C:\\tizcat\\src\\out\\Release\\chrome.exe";
const BUILT_IN = fs.existsSync(path.join(path.dirname(JIB), "yuzal-built-in"));
const STAGING = "C:\\tizcat-models-staging";
const REAL_CATALOG = path.resolve(__dirname, "..", "localai", "catalog.json");
const TEST_CATALOG = path.join(STAGING, "test", "catalog.json");
const UPLOAD = path.join(STAGING, "test-upload");
const HELPER = path.join(process.env.LOCALAPPDATA, "TizCat", "Local AI", "helper", "tizcat-local-ai.exe");

// Files from the staging folder, with byte ranges, as GitHub serves them.
function serveFiles(root) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, "");
      const file = path.join(root, rel);
      if (!file.startsWith(root) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
      const size = fs.statSync(file).size;
      const m = /bytes=(\d+)-/.exec(req.headers.range || "");
      if (m) {
        const start = Number(m[1]);
        res.writeHead(206, { "Content-Length": size - start, "Content-Range": `bytes ${start}-${size - 1}/${size}` });
        fs.createReadStream(file, { start }).pipe(res);
      } else {
        res.writeHead(200, { "Content-Length": size });
        fs.createReadStream(file).pipe(res);
      }
    }).listen(0, "127.0.0.1", () => resolve({ port: s.address().port, close: () => { s.close(); s.closeAllConnections(); } }));
  });
}

function servePage() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<title>Lighthouse museum</title><h1>The Lighthouse Museum</h1>
        <p>The Lighthouse Museum shows the history of lighthouses on the Atlantic coast. It is open from
        Tuesday to Sunday, ten in the morning to five in the afternoon. Tickets cost twelve dollars.</p>
        <a href="/visit">Plan your visit</a>
        <canvas id="sign" width="520" height="70"></canvas>
        <script>
          // The ferry sign is a picture: its words are not in the page's text,
          // so only OCR can read them.
          const c = document.getElementById("sign").getContext("2d");
          c.fillStyle = "#fff"; c.fillRect(0, 0, 520, 70);
          c.fillStyle = "#000"; c.font = "bold 30px Arial";
          c.fillText("Harbor ferry departs at 7:15", 12, 46);
        </script>`);
    }).listen(0, "127.0.0.1", () => resolve({ port: s.address().port, close: () => { s.close(); s.closeAllConnections(); } }));
  });
}

async function talk(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const waits = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); } };
  const cmd = (method, params) => new Promise((r) => { const id = ++seq; waits.set(id, r); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  const ev = async (expression) => {
    const m = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    const r = m.result || {};
    return r.exceptionDetails ? "THREW " + ((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text) : (r.result ? r.result.value : undefined);
  };
  return { ws, cmd, ev, close: () => ws.close() };
}
const list = async () => (await (await fetch(CDP + "/json/list")).json());
async function targetAt(part, type, tries = 80) {
  for (let i = 0; i < tries; i++) {
    const t = (await list()).find((x) => x.url.includes(part) && (!type || x.type === type));
    if (t) return talk(t.webSocketDebuggerUrl);
    await sleep(250);
  }
  return null;
}
async function until(fn, ms = 10000, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v && !(typeof v === "string" && v.startsWith("THREW"))) return v;
    await sleep(step);
  }
  return null;
}
// Click the button in the setup view whose text starts with `label`.
const click = (label, within = "#setup") => `(() => {
  const b = [...document.querySelectorAll(${JSON.stringify(within + " button")})]
    .find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}) && !b.disabled);
  if (!b) return false; b.click(); return true; })()`;

const out = { browser: JIB, failed: [] };
const ok = (name, cond, saw) => { out[name] = { pass: !!cond, saw }; if (!cond) out.failed.push(name); };

(async () => {
  if (!fs.existsSync(TEST_CATALOG) || !fs.existsSync(REAL_CATALOG)) {
    console.log("Skipped: the staging folder's test catalog or localai\\catalog.json is missing (see localai\\README.md).");
    process.exit(0);
  }
  const files = await serveFiles(UPLOAD);
  const page = await servePage();
  const fileBase = `http://127.0.0.1:${files.port}/`;

  // The real catalog, with the smallest model and the engine pointed here.
  const real = JSON.parse(fs.readFileSync(REAL_CATALOG, "utf8"));
  const test = JSON.parse(fs.readFileSync(TEST_CATALOG, "utf8"));
  const rebase = (u) => u.replace(/^file:\/\/\/C:\/tizcat-models-staging\/test-upload\//, fileBase);
  const fix = (f) => { if (f.url) f.url = rebase(f.url); for (const p of f.parts || []) p.url = rebase(p.url); return f; };
  real.engines = test.engines.map(fix);
  const small = real.models.find((m) => m.id === "qwen3.5-0.8b");
  small.files = test.models.find((m) => m.id === "qwen3.5-0.8b").files.map(fix);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tizcat-localai-"));
  const catPath = path.join(root, "test-catalog.json");
  fs.writeFileSync(catPath, JSON.stringify(real));
  const env = { ...process.env, TIZCAT_LOCALAI_ROOT: path.join(root, "Local AI"),
    TIZCAT_LOCALAI_CATALOG: "file:///" + catPath.replace(/\\/g, "/"), TIZCAT_LOCALAI_ALLOW: fileBase };

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "yuzal-localai-test-"));
  if (BUILT_IN) fs.cpSync(YUZAL, path.join(path.dirname(JIB), "yuzal"), { recursive: true });
  const proc = spawn(JIB, [
    `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`,
    ...(BUILT_IN ? [] : [`--load-extension=${YUZAL}`, "--silent-debugger-extension-api"]),
    "--no-first-run", "--no-default-browser-check", "--disable-sync", "--window-size=1300,900",
    `http://127.0.0.1:${page.port}/`,
  ], { stdio: "ignore", env });

  let browserWs = null, panel = null;
  try {
    const ver = await until(async () => { try { return await (await fetch(CDP + "/json/version")).json(); } catch { return null; } }, 20000);
    ok("browser started", !!ver, ver && ver.Browser);
    browserWs = await talk(ver.webSocketDebuggerUrl);
    const sw = await targetAt(`chrome-extension://${YUZAL_ID}/sw.js`, "service_worker");
    ok("Yuzal loaded", !!sw);
    if (sw) sw.close();

    await browserWs.cmd("Target.createTarget", { url: `chrome-extension://${YUZAL_ID}/mic.html`, newWindow: true });
    const probe = await targetAt(`chrome-extension://${YUZAL_ID}/mic.html`, "page");
    const win = await until(() => probe.ev(`chrome.tabs.query({}).then(ts => {
      const t = ts.find(t => (t.url||'').includes('127.0.0.1:${page.port}'));
      return t ? { windowId: t.windowId, tabId: t.id } : null; })`));
    // 1. A fresh TizCat has no model: the panel opens on the setup.
    await browserWs.cmd("Target.createTarget", { url: `chrome-extension://${YUZAL_ID}/panel.html?window=${win.windowId}`, newWindow: true });
    panel = await targetAt("/panel.html?window=", "page");
    const tabsBefore = await probe.ev("chrome.tabs.query({}).then(ts => ts.length)");
    const asks = await until(() => panel.ev(`!document.querySelector('#setup').classList.contains('hidden')
      && document.querySelector('#setup').textContent.includes('May Yuzal check this PC?')`), 20000);
    ok("a fresh install opens on the setup and asks first", asks);
    ok("the model list offers only the setup", await panel.ev(`[...document.querySelectorAll('#engine option')].map(o => o.value).join(',')`) === "__setup__");

    // 2. With permission, the helper reads the PC and Yuzal suggests a model.
    await panel.ev(click("Yes, check my PC"));
    const suggested = await until(() => panel.ev(`(() => { const t = document.querySelector('#setup').textContent;
      if (!t.includes('Suggested for this PC')) return null;
      const best = document.querySelector('#setup .setup-model.best .sm-name');
      const pc = document.querySelector('#setup .setup-small');
      return { model: best && best.firstChild.textContent, pc: pc && pc.textContent }; })()`), 30000);
    ok("the PC was checked and a model suggested", suggested && suggested.model, suggested);
    ok("the PC line names its memory and graphics", suggested && /GB memory/.test(suggested.pc || ""), suggested && suggested.pc);
    // Yuzal asks tizcat.com first whether the page is there, over the
    // internet, so the tab comes a moment after the suggestion.
    const explainerUp = await fetch("https://www.tizcat.com/local-ai", { method: "HEAD" }).then((r) => r.ok).catch(() => false);
    const tabCount = () => probe.ev("chrome.tabs.query({}).then(ts => ts.length)");
    if (explainerUp) await until(async () => (await tabCount()) > tabsBefore, 15000);
    else await sleep(3000);
    const tabsAfter = await tabCount();
    const explainerUrl = await probe.ev(`chrome.tabs.query({}).then(ts => (ts.find(t => /tizcat\\.com\\/local-ai/.test(t.pendingUrl || t.url || '')) || {}).pendingUrl
      || (ts.find(t => /tizcat\\.com\\/local-ai/.test(t.url || '')) || {}).url || '')`);
    ok("the explainer page opens once if it exists, and only then", explainerUp
      ? tabsAfter === tabsBefore + 1 && /tizcat\.com\/local-ai#[a-z0-9.-]+$/.test(explainerUrl)
      : tabsAfter === tabsBefore, { explainerUp, tabsBefore, tabsAfter, explainerUrl });

    // 3. Install the smallest model: download, check, join, start.
    await panel.ev(`(() => { const d = document.querySelector('#setup details.setup-more'); if (d) d.open = true; return true; })()`);
    const started = await panel.ev(`(() => {
      const card = [...document.querySelectorAll('#setup .setup-model')].find(c => c.querySelector('.sm-name').firstChild.textContent === 'Qwen3.5 0.8B');
      const b = card && [...card.querySelectorAll('button')].find(b => b.textContent.startsWith('Install'));
      if (!b) return false; b.click(); return true; })()`);
    ok("the install button is there", started);
    const t0 = Date.now();
    const sawProgress = await until(() => panel.ev(`document.querySelector('#setup .setup-bar') ? document.querySelector('#setup').textContent : null`), 15000);
    ok("the download shows its progress", sawProgress && /Installing Qwen3\.5 0\.8B/.test(sawProgress), sawProgress && sawProgress.slice(0, 160));
    const ready = await until(() => panel.ev(`(() => { const t = document.querySelector('#setup').textContent;
      return /is ready/.test(t) ? t : /did not start|could not start|failed|did not match/.test(t) ? 'FAIL: ' + t : null; })()`), 240000, 500);
    ok("installed, checked and started", ready && !ready.startsWith("FAIL"), ready && ready.slice(0, 220));
    // This PC has a graphics card with Vulkan: the engine must use it.
    ok("it runs on the graphics card", ready && /with the graphics card/.test(ready), ready && ready.slice(0, 220));
    out.install_seconds = Math.round((Date.now() - t0) / 1000);

    await panel.ev(click("Start chatting"));
    const chosen = await until(() => panel.ev(`(() => { const v = document.querySelector('#engine').value;
      return !document.querySelector('#panel').classList.contains('setup-open') && v.startsWith('tizcat-local|') ? v : null; })()`), 15000);
    ok("the model list now has the model, chosen", chosen === "tizcat-local|fast|qwen3.5-0.8b", chosen);
    const light = await until(() => panel.ev(`document.querySelector('#backend-light').className.includes('ok') ? document.querySelector('#backend-light').title : null`), 60000);
    ok("the light says the model is ready", light, light);

    // 4. A question about the page, answered on this PC.
    const before = await panel.ev(`document.querySelectorAll('#chat .bubble.assistant').length`);
    await panel.ev(`(() => { const i = document.querySelector('#input'); i.value = 'What is this page about?'; document.querySelector('#btn-send').click(); return true; })()`);
    const answer = await until(() => panel.ev(`(() => { const b = document.querySelectorAll('#chat .bubble.assistant');
      return b.length > ${before} ? b[b.length - 1].textContent : null; })()`), 120000, 500);
    ok("it answers about the page from this PC", answer && answer.length > 10 && !/could not start|stopped answering/.test(answer), answer);
    ok("the answer is about the page", answer && /lighthouse|museum/i.test(answer), answer);

    // 4b. Effort offers this model its four levels, and Reads its four choices.
    const effortValues = await panel.ev(`[...document.querySelectorAll('#effort option')].map(o => o.value).join(',')`);
    ok("Effort offers no thinking and three thinking levels", effortValues === ",low,medium,high", effortValues);
    const readsValues = await panel.ev(`[...document.querySelectorAll('#reads option')].map(o => o.value).join(',')`);
    ok("Reads offers auto, page text, image and text + image, with its eye", readsValues === "auto,text,ocr,both"
      && await panel.ev(`[...document.querySelectorAll('#reads option')].map(o => o.textContent).join(',')`) === "auto,page text,image,text + image"
      && await panel.ev(`!!document.querySelector('#reads-wrap svg.eye') && !document.querySelector('#reads-wrap').classList.contains('hidden')`), readsValues);

    // 4c. "image" (OCR inside) reads words that are only in a picture.
    await panel.ev(`(() => { const r = document.querySelector('#reads'); r.value = 'ocr'; r.onchange(); return true; })()`);
    const eyeLit = await panel.ev(`document.querySelector('#reads-wrap').classList.contains('ocr-on')`);
    const beforeOcr = await panel.ev(`document.querySelectorAll('#chat .bubble.assistant').length`);
    await panel.ev(`(() => { const i = document.querySelector('#input'); i.value = 'What time does the harbor ferry depart? Answer with the time.'; document.querySelector('#btn-send').click(); return true; })()`);
    const ocrAnswer = await until(() => panel.ev(`(() => { const b = document.querySelectorAll('#chat .bubble.assistant');
      return b.length > ${beforeOcr} ? b[b.length - 1].textContent : null; })()`), 120000, 500);
    ok("with image chosen, the eye is lit", eyeLit, eyeLit);
    ok("image reads the time that is only in a picture", ocrAnswer && /7[:.]15/.test(ocrAnswer), ocrAnswer);
    await panel.ev(`(() => { const r = document.querySelector('#reads'); r.value = 'auto'; r.onchange(); return true; })()`);

    // 4d. "Think a little": the model thinks within its cap, then answers.
    await panel.ev(`(() => { const e = document.querySelector('#effort'); e.value = 'low'; e.onchange(); return true; })()`);
    const beforeThink = await panel.ev(`document.querySelectorAll('#chat .bubble.assistant').length`);
    const tThink = Date.now();
    await panel.ev(`(() => { const i = document.querySelector('#input'); i.value = 'How much does a ticket to the museum cost? One sentence.'; document.querySelector('#btn-send').click(); return true; })()`);
    const thinkAnswer = await until(() => panel.ev(`(() => { const b = document.querySelectorAll('#chat .bubble.assistant');
      return b.length > ${beforeThink} ? b[b.length - 1].textContent : null; })()`), 180000, 500);
    ok("with 'think a little', it thinks and still answers", thinkAnswer && /twelve|12/i.test(thinkAnswer),
      { answer: thinkAnswer, seconds: Math.round((Date.now() - tThink) / 1000) });
    await panel.ev(`(() => { const e = document.querySelector('#effort'); e.value = ''; e.onchange(); return true; })()`);

    // 5. The form for typing the details in gives a suggestion too (reopened
    //    from the model list, as a person would).
    await panel.ev(`(() => { const e = document.querySelector('#engine'); e.value = '__setup__'; e.onchange(); return true; })()`);
    await until(() => panel.ev(`document.querySelector('#setup').textContent.includes("I'll enter it myself")`), 10000);
    await panel.ev(click("I'll enter it myself"));
    await until(() => panel.ev(`!!document.querySelector('#su-ram')`));
    await panel.ev(`(() => { document.querySelector('#su-ram').value = '8'; const k = document.querySelector('#su-gkind'); k.value = 'none'; k.onchange(); return true; })()`);
    await panel.ev(click("Suggest a model"));
    const manual = await until(() => panel.ev(`(() => { const t = document.querySelector('#setup').textContent;
      if (!t.includes('You entered:')) return null;
      const best = document.querySelector('#setup .setup-model.best .sm-name');
      return best ? best.firstChild.textContent : 'none'; })()`), 15000);
    ok("details typed in by hand get a small model for an 8 GB PC", manual && /Qwen3\.5 (0\.8|2|4)B/.test(manual), manual);

    // 6. Without Jeep's Python helper the buttons that need it are hidden.
    const pyUp = await fetch("http://127.0.0.1:5050/api/health").then((r) => r.ok).catch(() => false);
    const hidden = await panel.ev(`['#btn-voice','#btn-attach','#btn-snap','#btn-threads'].map(s => document.querySelector(s).classList.contains('hidden'))`);
    ok("the Python helper's buttons show only when it runs", pyUp ? hidden.every((h) => !h) : hidden.every((h) => h), { pythonHelper: pyUp, hidden });
  } catch (e) {
    ok("no unexpected error", false, String((e && e.stack) || e));
  } finally {
    try { if (panel) panel.close(); } catch { /* ignore */ }
    try { if (browserWs) { await browserWs.cmd("Browser.close"); browserWs.close(); } } catch { /* ignore */ }
    await sleep(1500);
    try { proc.kill(); } catch { /* ignore */ }
    // The engine the test started, and its folder.
    try { execFileSync(HELPER, ["--cmd", '{"cmd":"stop"}'], { env }); } catch { /* ignore */ }
    files.close(); page.close();
    await sleep(1500);
    // LOCALAI_KEEP=1 keeps the helper's folder (logs, engine, model) to look at.
    const keep = process.env.LOCALAI_KEEP ? [root] : [];
    if (keep.length) out.kept = root;
    for (const p of [profile, root]) {
      if (keep.includes(p)) continue;
      try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* still locked */ }
    }
  }
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.failed.length ? 1 : 0);
})();
