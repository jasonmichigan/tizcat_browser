// Yuzal's local AI setup, in her panel: check the PC (with permission) or
// take its details by hand, suggest the model and settings that suit it,
// point to tizcat.com's page about the models, install, and get it ready.
//
// TizCat is installed with no AI at all; this is where it gets one.
import * as localai from "./lib/localai.js";
import * as pick from "./lib/localai_pick.js";

const CATALOG_URL = "https://raw.githubusercontent.com/jasonmichigan/tizcat-models/main/catalog.json";

let box = null;              // the #setup element
let hooks = {};              // { onReady(id, entry), onClose() }
let state = { hw: null, catalog: null, installed: [], helperMissing: false, polling: null };

const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") e.className = v;
    else if (k === "onclick") e.onclick = v;
    else if (k === "html") e.innerHTML = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
  return e;
};
const gb = (n) => `${(Math.round(Number(n) * 10) / 10).toFixed(1)} GB`;

export function init(el, callbacks) {
  box = el;
  hooks = callbacks || {};
}

export function isOpen() { return box && !box.classList.contains("hidden"); }

export function close() {
  stopPolling();
  if (!box) return;
  box.classList.add("hidden");
  if (hooks.onClose) hooks.onClose();
}

function show(...content) {
  box.innerHTML = "";
  box.classList.remove("hidden");
  const head = h("div", { class: "setup-head" },
    h("span", { class: "setup-title" }, "Local AI"),
    state.installed.length ? h("button", { class: "setup-x", title: "Back to the chat", onclick: close }, "✕") : null);
  // A missing note is passed as null: append() would print it as "null".
  box.append(head, ...content.filter((c) => c != null && c !== false));
}

async function refreshInstalled() {
  const hi = await localai.helper("hello");
  state.helperMissing = !hi.ok;
  state.installed = (hi.ok && hi.installed) || [];
  return hi;
}

// The first screen. `reason` is a line above it, when there is one.
export async function open(reason) {
  stopPolling();
  await refreshInstalled();
  // A download that was going on when the panel closed: show it again (or
  // finish it, if it ended meanwhile).
  const p = await localai.prefs();
  if (p.pending && p.pending.id && !state.helperMissing) {
    const pr = await localai.helper("progress", { id: p.pending.id });
    const running = ["starting", "downloading", "verifying", "joining"].includes(pr.state);
    if (pr.ok && (running || pr.state === "done" || pr.state === "paused")) {
      const cat = state.catalog || await loadCatalog();
      const m = cat && (cat.models || []).find((x) => x.id === p.pending.id);
      if (m) {
        state.catalog = cat;
        const r = { id: m.id, model: m, settings: p.pending.settings };
        if (pr.state === "done") return ready(r);
        return progress(r);
      }
    }
  }
  const intro = state.installed.length
    ? "Pick another model for this PC, or remove one. Everything Yuzal does with a local model stays on this PC."
    : "Yuzal answers with an AI model that runs on this PC, so what you ask and the pages she reads never leave it. TizCat comes without one; let's find the right one for this PC.";
  show(
    reason ? h("p", { class: "setup-note" }, reason) : null,
    h("p", {}, intro),
    h("div", { class: "setup-card" },
      h("p", { class: "setup-strong" }, "May Yuzal check this PC?"),
      h("p", { class: "setup-small" },
        "She reads its memory, processor, graphics card and free disk space to suggest a model and its settings. Nothing is sent anywhere."),
      h("div", { class: "setup-row" },
        h("button", { class: "primary", onclick: () => checkPc() }, "Yes, check my PC"),
        h("button", { onclick: () => manual() }, "I'll enter it myself"))),
    state.installed.length ? installedList() : null);
}

async function checkPc() {
  show(h("p", {}, "Checking this PC…"));
  const res = await localai.helper("hardware");
  if (!res.ok) {
    state.helperMissing = !!res.missing;
    return manual(res.missing
      ? "TizCat's Local AI helper is not installed, so Yuzal cannot look at this PC. Enter its details below to see which model suits it."
      : "Yuzal could not read this PC's details (" + (res.error || "no answer") + "). Enter them below instead.");
  }
  const hw = res.hardware || {};
  if (!hw.ram_gb) return manual("Yuzal could not read how much memory this PC has. Enter it below.", hw);
  state.hw = { ...hw, source: "check" };
  return suggest();
}

// The form for typing the PC's details in.
function manual(why, known) {
  const k = known || state.hw || {};
  const g = pick.bestGpu(k);
  const opt = (vals, cur, fmt) => vals.map((v) => h("option", { value: v, selected: Number(v) === Number(cur) }, fmt(v)));
  const ram = h("select", { id: "su-ram" }, opt([4, 8, 12, 16, 24, 32, 48, 64, 96, 128], nearest(k.ram_gb, [4, 8, 12, 16, 24, 32, 48, 64, 96, 128]) || 16, (v) => `${v} GB`));
  const kind = h("select", { id: "su-gkind" },
    h("option", { value: "none", selected: !g }, "Built-in graphics only, or not sure"),
    h("option", { value: "card", selected: !!g }, "A separate graphics card (NVIDIA, AMD or Intel Arc)"));
  const vram = h("select", { id: "su-vram" }, opt([2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48], nearest(g && g.vram_gb, [2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48]) || 8, (v) => `${v} GB of its own memory`));
  const disk = h("select", { id: "su-disk" }, opt([5, 10, 20, 40, 80, 200], nearest(k.disk_free_gb, [5, 10, 20, 40, 80, 200], true) || 40, (v) => v === 200 ? "more than 100 GB free" : `about ${v} GB free`));
  const vramRow = h("label", { class: "setup-field" + (g ? "" : " hidden") }, "Graphics card memory", vram);
  kind.onchange = () => vramRow.classList.toggle("hidden", kind.value !== "card");
  show(
    why ? h("p", { class: "setup-note" }, why) : null,
    h("p", {}, "This PC's details:"),
    h("label", { class: "setup-field" }, "Memory (RAM)", ram),
    h("label", { class: "setup-field" }, "Graphics", kind),
    vramRow,
    h("label", { class: "setup-field" }, "Free disk space", disk),
    h("p", { class: "setup-small" },
      "Where to find these in Windows: Settings > System > About shows the memory (\"Installed RAM\"). Task Manager > Performance > GPU shows a graphics card and its \"Dedicated GPU memory\". File Explorer > This PC shows free space."),
    h("div", { class: "setup-row" },
      h("button", { class: "primary", onclick: () => {
        state.hw = pick.manualHardware({ ramGb: ram.value, gpuKind: kind.value, gpuGb: vram.value, diskGb: disk.value });
        suggest();
      } }, "Suggest a model"),
      h("button", { onclick: () => open() }, "Back")));
}

function nearest(v, list, floor) {
  v = Number(v);
  if (!Number.isFinite(v) || v <= 0) return 0;
  let best = list[0];
  for (const x of list) {
    if (floor ? x <= v : Math.abs(x - v) < Math.abs(best - v)) best = x;
  }
  return best;
}

async function loadCatalog() {
  const res = await localai.helper("catalog");
  if (res.ok && res.catalog) return res.catalog;
  // Without the helper, read the list directly: the suggestion still works,
  // only installing needs the helper.
  try {
    const r = await fetch(CATALOG_URL, { cache: "no-store" });
    if (r.ok) return await r.json();
  } catch { /* fall through */ }
  return null;
}

async function suggest() {
  show(h("p", {}, "Looking at TizCat's models…"));
  state.catalog = await loadCatalog();
  if (!state.catalog) {
    return show(h("p", { class: "setup-note" }, "TizCat's list of models could not be downloaded. Check the internet connection and try again."),
      h("button", { class: "primary", onclick: () => suggest() }, "Try again"));
  }
  await refreshInstalled();
  const { rows, pick: best } = pick.judge(state.catalog, state.hw);
  const installedIds = new Set(state.installed.map((m) => m.id));
  const pcLine = h("p", { class: "setup-small" },
    (state.hw.source === "manual" ? "You entered: " : "This PC: ") + pick.describeHardware(state.hw) + ". ",
    h("a", { href: "#", onclick: (e) => { e.preventDefault(); manual(null, state.hw); } }, "Change"));

  const explainer = h("button", { class: "setup-link", onclick: () => openExplainer(best && best.id) },
    "What are these models? (tizcat.com)");

  const bestCard = best
    ? modelCard(best, { recommended: true, installed: installedIds.has(best.id) })
    : h("p", { class: "setup-note" }, "None of TizCat's models fits this PC well. The smallest is listed below; it may be slow.");
  const others = rows.filter((r) => !best || r.id !== best.id);

  show(
    pcLine,
    h("p", { class: "setup-strong" }, best ? "Suggested for this PC" : "TizCat's models"),
    bestCard,
    explainer,
    state.helperMissing ? h("p", { class: "setup-note" }, "Installing needs TizCat's Local AI helper, which is missing on this PC. Reinstall TizCat to get it.") : null,
    h("details", { class: "setup-more" },
      h("summary", {}, `Other models (${others.length})`),
      ...others.map((r) => modelCard(r, { installed: installedIds.has(r.id) }))));

  // The page about the models, opened once, the first time there is a
  // suggestion to read about (and only if the page is there).
  const p = await localai.prefs();
  if (!p.explainerShown && best) {
    try {
      const r = await fetch(localai.EXPLAINER, { method: "HEAD", cache: "no-store" });
      if (r.ok) { await localai.savePrefs({ explainerShown: true }); openExplainer(best.id); }
    } catch { /* stays a button */ }
  }
}

function openExplainer(id) {
  chrome.tabs.create({ url: localai.EXPLAINER + (id ? "#" + id : ""), active: true });
}

function modelCard(r, { recommended, installed }) {
  const m = r.model;
  const facts = [];
  facts.push(`${gb(m.download_gb)} download`);
  if (m.vision) facts.push("sees pictures");
  if (m.thinking) facts.push("can think step by step");
  facts.push(`by ${m.maker}`);
  const card = h("div", { class: "setup-model" + (recommended ? " best" : "") + (r.fits ? "" : " nofit") },
    h("div", { class: "sm-name" }, m.name, recommended ? h("span", { class: "sm-badge" }, "Best for this PC") : null,
      installed ? h("span", { class: "sm-badge ok" }, "Installed") : null),
    h("div", { class: "sm-sum" }, m.summary),
    h("div", { class: "setup-small" }, facts.join(" · ")));
  if (r.settings) {
    card.append(h("div", { class: "sm-fit" },
      `${r.why} An answer about a page should take about ${fmtEta(Math.max(1, r.seconds))} (${r.speed}); ` +
      `it writes about ${r.wordsS} words a second. These are guesses for this PC.`));
    card.append(settingsBox(r));
  } else {
    card.append(h("div", { class: "sm-fit" }, r.why));
  }
  const row = h("div", { class: "setup-row" });
  if (installed) {
    row.append(h("button", { class: "primary", onclick: () => useModel(r) }, "Use it"),
      h("button", { onclick: () => removeModel(r.id, m.name) }, "Remove"));
  } else if (r.fits) {
    row.append(h("button", { class: recommended ? "primary" : "", disabled: state.helperMissing,
      onclick: () => install(r) }, `Install ${m.name}`));
  }
  card.append(row);
  return card;
}

// The suggested settings, which the person may change before installing.
function settingsBox(r) {
  const s = r.settings;
  const ctxs = [4096, 8192, 16384, 32768].filter((c) => c <= (Number(r.model.ctx_max) || 32768));
  const ctx = h("select", {}, ...ctxs.map((c) => h("option", { value: c, selected: c === s.ctx },
    `${c / 1024}K tokens (about ${Math.round(c * 0.75 / 1000)} thousand words)`)));
  const gpu = h("input", { type: "checkbox", checked: s.gpu !== "off" });
  const save = () => { r.settings = { ...s, ctx: Number(ctx.value), gpu: gpu.checked ? "auto" : "off" }; };
  ctx.onchange = save;
  gpu.onchange = save;
  const where = s.where === "gpu" ? "all on the graphics card" : s.where === "split" ? "graphics card and memory" : "processor and memory";
  return h("details", { class: "sm-settings" },
    h("summary", {}, `Settings: ${s.ctx / 1024}K context, ${where}${s.threads ? `, ${s.threads} processor threads` : ""}`),
    h("label", { class: "setup-field" }, "How much of the conversation and page it keeps in mind", ctx),
    h("label", { class: "setup-check" }, gpu, " Use the graphics card"),
    h("p", { class: "setup-small" }, "A longer memory needs more of the PC's memory. These were chosen to fit this PC; change them only if answers are cut short or the model is slow."));
}

async function install(r) {
  await localai.savePrefs({ pending: { id: r.id, settings: r.settings } });
  const res = await localai.helper("install", { id: r.id });
  if (!res.ok) {
    return show(h("p", { class: "setup-note" }, "The download could not start: " + (res.error || "unknown error")),
      h("button", { onclick: () => suggest() }, "Back"));
  }
  progress(r);
}

function stopPolling() {
  if (state.polling) { clearInterval(state.polling); state.polling = null; }
}

function progress(r) {
  const m = r.model;
  const bar = h("div", { class: "setup-bar" }, h("div", { class: "setup-fill" }));
  const line = h("p", { class: "setup-small" }, "Starting…");
  const cancel = h("button", { onclick: async () => { await localai.helper("cancel", { id: r.id }); } }, "Cancel");
  show(h("p", { class: "setup-strong" }, `Installing ${m.name}`),
    bar, line,
    h("p", { class: "setup-small" }, "You can close this panel or keep browsing: the download goes on. Every file is checked against its fingerprint before it is used."),
    h("div", { class: "setup-row" }, cancel));
  const tick = async () => {
    const p = await localai.helper("progress", { id: r.id });
    if (!p.ok) { line.textContent = "Waiting for the helper…"; return; }
    const done = Number(p.done_bytes) || 0, total = Number(p.total_bytes) || 0;
    if (total) bar.firstChild.style.width = `${Math.min(100, (done / total) * 100).toFixed(1)}%`;
    const st = p.state;
    if (st === "done") { stopPolling(); return ready(r); }
    if (st === "error" || st === "canceled" || st === "paused") {
      stopPolling();
      const msg = st === "error" ? (p.message || "The download failed.") : st === "canceled" ? "Canceled." : "The download stopped.";
      line.textContent = msg + (st === "canceled" ? "" : " Press Try again to carry on where it stopped.");
      cancel.replaceWith(h("button", { class: "primary", onclick: () => install(r) }, "Try again"),
        h("button", { onclick: () => suggest() }, "Back"));
      return;
    }
    const what = st === "verifying" ? "Checking" : st === "joining" ? "Putting together" : "Downloading";
    const speed = Number(p.speed_bps) || 0, eta = Number(p.eta_s);
    line.textContent = `${what} ${p.file || ""}: ${gb(done / 1e9)} of ${gb(total / 1e9)}` +
      (speed > 0 && st === "downloading" ? `, ${(speed / 1e6).toFixed(0)} MB/s` : "") +
      (eta > 0 && st === "downloading" ? `, about ${fmtEta(eta)} left` : "");
  };
  tick();
  state.polling = setInterval(tick, 1000);
}

function fmtEta(s) {
  if (s < 90) return `${Math.max(1, Math.round(s))} seconds`;
  if (s < 5400) return `${Math.round(s / 60)} minutes`;
  return `${(s / 3600).toFixed(1)} hours`;
}

async function ready(r) {
  const p = await localai.prefs();
  const settings = { ...(p.settings || {}), [r.id]: (p.pending && p.pending.id === r.id ? p.pending.settings : r.settings) || {} };
  await localai.savePrefs({ settings, model: r.id, pending: null });
  show(h("p", { class: "setup-strong" }, `${r.model.name} is installed`), h("p", {}, "Loading it for the first time…"));
  const res = await localai.ensureServer(r.id);
  await refreshInstalled();
  if (!res.ok) {
    return show(h("p", { class: "setup-note" }, `${r.model.name} is installed but did not start: ${res.error || "unknown error"}`),
      h("p", { class: "setup-small" }, "Try a smaller context under Settings, or a smaller model."),
      h("div", { class: "setup-row" }, h("button", { class: "primary", onclick: () => suggest() }, "Back to the models")));
  }
  const where = res.engine === "vulkan" ? "with the graphics card" : "on the processor";
  show(h("p", { class: "setup-strong" }, `${r.model.name} is ready`),
    h("p", {}, `It runs on this PC ${where}. Ask Yuzal anything: what you ask, and the pages she reads, stay here.`),
    h("div", { class: "setup-row" }, h("button", { class: "primary", onclick: () => { close(); if (hooks.onReady) hooks.onReady(r.id); } }, "Start chatting")));
}

async function useModel(r) {
  const p = await localai.prefs();
  const settings = { ...(p.settings || {}) };
  if (r.settings && !settings[r.id]) settings[r.id] = r.settings;
  await localai.savePrefs({ settings, model: r.id });
  close();
  if (hooks.onReady) hooks.onReady(r.id);
}

async function removeModel(id, name) {
  if (!confirm(`Remove ${name} from this PC? You can install it again later.`)) return;
  const res = await localai.helper("remove", { id });
  if (!res.ok) { alert(res.error || "It could not be removed."); return; }
  localai.forgetServer();
  const p = await localai.prefs();
  if (p.model === id) await localai.savePrefs({ model: "" });
  await refreshInstalled();
  if (hooks.onReady) hooks.onReady(null);
  if (state.catalog && state.hw) suggest(); else open();
}

function installedList() {
  const list = h("div", { class: "setup-card" }, h("p", { class: "setup-strong" }, "On this PC"));
  for (const m of state.installed) {
    list.append(h("div", { class: "setup-inst" }, h("span", {}, m.name || m.id),
      h("button", { onclick: () => useModel({ id: m.id, model: m.entry || {}, settings: null }) }, "Use"),
      h("button", { onclick: () => removeModel(m.id, m.name || m.id) }, "Remove")));
  }
  return list;
}
