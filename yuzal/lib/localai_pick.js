// Which local model suits this PC, and with which settings.
//
// Pure functions, so the same answer comes from the helper's PC check and
// from details typed in by hand, and the tests can run it with no browser
// (tests/localai-unit.test.mjs).
//
// The arithmetic, in plain words:
//   - A model needs room for its file (the weights), the picture reader if it
//     sees, its working memory for the conversation (grows with the context
//     size), and a little scratch space. Part of every file (the table of word
//     pieces) stays in the PC's memory even when the rest fits on the card.
//   - Fully on a graphics card with its own memory is fastest. A model that
//     does not fit there is split between the card and the PC's memory, and a
//     PC without such a card runs it on the processor.
//   - One of Yuzal's answers has two halves: reading the page (about 2,000
//     tokens) and writing the reply (about 120). Writing speed is memory
//     bandwidth divided by the bytes read per word; models that use only part
//     of their weights per word (Gemma 4 26B, gpt-oss 20B) read far fewer.
//     Reading speed is computing power: fast on a graphics card, slow on a
//     processor, and slowest for those same partial models on a processor,
//     because reading a page touches all their parts.
// Every constant was measured on the test PC (localai/MODELS_TESTED.md);
// for other PCs they are guesses, and the panel says so.

// The graphics card (all measured on the test PC, in GiB): Windows' desktop
// kept 0.75 of the 8 GB card; llama.cpp's --fit leaves 1 more free on
// purpose, and loads the picture reader only after that check, into the rest.
const DESKTOP_GB = 0.75;
const FIT_MARGIN_GB = 1.0;
// A mixture-of-experts model: only some of its weights work on each word.
function isMoe(model) {
  if (model.moe != null) return !!model.moe;
  return (Number(model.active_b) || 0) < (Number(model.params_b) || 0) * 0.6;
}
function computeGb(model) {        // measured 0.06 to 0.16 (dense), 0.2 to 0.36 (partial)
  return isMoe(model) ? 0.35 : 0.15;
}
const CTX_STEPS = [32768, 16384, 8192, 4096];
export const PROMPT_TOKENS = 2000; // a page plus Yuzal's instructions
export const PROMPT_TOKENS_CPU = 1200; // the shorter page Yuzal sends a processor
export const REPLY_TOKENS = 120;   // a few sentences and an action or two
const COMFORT_SECONDS = 15;        // longer than this per answer feels like waiting

// Writing: effective memory bandwidth, GB/s, as llama.cpp reaches it.
function gpuBandwidth(vramGb) {
  if (vramGb >= 16) return 300;
  if (vramGb >= 10) return 220;
  if (vramGb >= 6) return 125;      // the test PC's 8 GB laptop card
  return 80;
}
const TEST_GPU_BW = 125;
const TEST_CORES = 20;
const CPU_BANDWIDTH = 20;           // measured: dual-channel DDR5 laptop, 16 threads

// Reading a page, tokens a second, when nothing was measured.
function gpuPrefill(model) {
  return (Number(model.active_b) || 4) <= 2.5 ? 1000 : 600;   // measured 570 to 950
}
function cpuPrefill(model) {
  // Per billion parameters a batch touches; partial models touch all of theirs.
  const moe = isMoe(model);
  const touched = moe ? Number(model.params_b) || 1 : Number(model.active_b) || 1;
  return (moe ? 250 : 230) / touched;
}

// Reading on a processor is computing power: roughly the number of cores,
// with diminishing returns (the test PC's 20 are 8 fast and 12 efficient).
function coreScale(cores) {
  return Math.min(1.2, Math.max(0.3, Math.pow((Number(cores) || 8) / TEST_CORES, 0.7)));
}

// The test PC every model was measured on (catalog "tested.speed"), and the
// context size it was measured with (without the picture reader).
const TEST_PC = { ram_gb: 31.6, cores: TEST_CORES, gpus: [{ name: "test card", vram_gb: 7.77, dedicated: true }] };
const TEST_CTX = 8192;

// Speeds from first principles: writing from memory bandwidth, reading from
// computing power, mixed by how much of the model sits in the PC's memory.
// They are then corrected per model by what was measured on the test PC.
function rawSpeeds(model, hw, place) {
  const size = Math.max(0.1, fileGiB(model.model_gb || 1) - hostOnlyGb(model));
  const share = isMoe(model) ? Math.min(1, (Number(model.active_b) || 1) / (Number(model.params_b) || 1)) : 1;
  const perToken = size * share;              // GiB read for each token
  const cores = Number(hw && hw.cores) || 8;
  const cpuWrite = CPU_BANDWIDTH / perToken;
  const cpuRead = cpuPrefill(model) * coreScale(cores);
  const f = spillShare(place);
  if (f >= 1) return { write: cpuWrite, read: cpuRead };
  const bw = gpuBandwidth(bestGpu(hw).vram_gb);
  const cardWrite = bw / perToken;
  const cardRead = gpuPrefill(model) * Math.min(2.5, Math.max(0.6, bw / TEST_GPU_BW));
  // Writing waits for the slow part; reading a page sends even the weights
  // in memory through the card in large batches, so it degrades gently.
  return { write: 1 / ((1 - f) / cardWrite + f / cpuWrite), read: cardRead * (1 - f) + cpuRead * f };
}

// How far the formula was off for this model on the test PC, for the kind of
// placement measured ("vulkan" was all on its card or split; "cpu" was the
// processor alone). 1 when nothing was measured.
function correction(model, where, family) {
  const own = ownCorrection(model, where);
  if (own || !family) return own || { write: 1, read: 1 };
  // Not measured: the nearest measured model of the same family was off by
  // about as much (the same architecture, and the same engine code).
  const size = Number(model.params_b) || 1;
  let best = null;
  for (const m of family) {
    if (m === model || isMoe(m) !== isMoe(model)) continue;
    const c = ownCorrection(m, where);
    if (c && (!best || Math.abs((Number(m.params_b) || 1) - size) < best.d)) best = { c, d: Math.abs((Number(m.params_b) || 1) - size) };
  }
  return best ? best.c : { write: 1, read: 1 };
}

function ownCorrection(model, where) {
  const t = (model.tested && model.tested.speed) || {};
  const m = where === "cpu" ? t.cpu : t.vulkan;
  if (!m || !m.write_tok_s || !m.read_tok_s) return null;
  const place = where === "cpu" ? { where: "cpu", need: 1, cardGb: 1, spillGb: 1 } : placement(model, TEST_PC, TEST_CTX, false);
  if (place.where === "none") return null;
  // A measurement split across the card says little about a model that will
  // sit fully on a bigger card, and the other way round.
  if (where !== "cpu" && (place.where === "gpu") !== (where === "gpu")) return null;
  const raw = rawSpeeds(model, TEST_PC, place);
  const clamp = (x) => Math.min(3, Math.max(0.33, x));
  return { write: clamp(m.write_tok_s / raw.write), read: clamp(m.read_tok_s / raw.read) };
}

// Units. The catalog gives file sizes in GB (10^9 bytes, as Hugging Face and
// GitHub do); Windows, and so the helper, gives memory and disk space in GiB
// (2^30 bytes), and llama.cpp's memory figures (kv_mb_per_1k, host_only_gb)
// are MiB and GiB too. Everything below is in GiB.
const GIB = 1e9 / 2 ** 30;          // one GB in GiB, 0.931
const fileGiB = (gb) => (Number(gb) || 0) * GIB;

export function ramReserveGb(ramGb) {
  // Windows, TizCat and a few tabs.
  return Math.max(3, ramGb * 0.25);
}

// The best graphics card with its own memory, or null.
export function bestGpu(hw) {
  const gpus = (hw && hw.gpus) || [];
  let best = null;
  for (const g of gpus) {
    if (!g || !g.dedicated) continue;
    if (!best || (g.vram_gb || 0) > (best.vram_gb || 0)) best = g;
  }
  return best;
}

export function kvGb(model, ctx) {
  const per1k = Number(model.kv_mb_per_1k) || 60;
  const base = Number(model.ctx_base_mib) || 0;
  return (per1k * (ctx / 1024) + base) / 1024;
}

// Part of every model stays in the PC's memory even when it "fits" on the
// card: the table of word pieces (and Gemma 4's per-layer tables), which
// llama.cpp leaves there because only one row of it is read per word.
function hostOnlyGb(model) {
  return Math.min(fileGiB(model.model_gb), Number(model.host_only_gb) || 0);
}

// What one model needs at this context size: the part llama.cpp fits onto a
// card (weights, conversation memory, scratch), the picture reader, and the
// part that always stays in the PC's memory.
export function needGb(model, ctx, withVision = true) {
  const mm = withVision && model.vision ? fileGiB(model.mmproj_gb) : 0;
  const host = hostOnlyGb(model);
  const fit = fileGiB(model.model_gb) - host + kvGb(model, ctx) + computeGb(model);
  return { fit, mm, host, card: fit + mm, total: fit + mm + host };
}

// Where a model would run at this context size: "gpu" (all on the card),
// "split" (card and memory), "cpu" (processor only) or "none" (too big).
export function placement(model, hw, ctx, withVision = true) {
  const n = needGb(model, ctx, withVision);
  const need = n.total;
  const gpu = bestGpu(hw);
  const ram = Number(hw && hw.ram_gb) || 0;
  const usableRam = Math.max(0, ram - ramReserveGb(ram));
  if (gpu) {
    const free = Math.max(0, (gpu.vram_gb || 0) - DESKTOP_GB);
    const room = Math.max(0, free - FIT_MARGIN_GB);      // what --fit may fill
    // --fit does not count the picture reader, which is loaded afterwards
    // into what is left: it must still fit, with a little to spare.
    if (n.fit <= room && n.fit + n.mm <= free - 0.25 && n.host <= usableRam) {
      return { where: "gpu", need, cardGb: n.card, spillGb: 0 };
    }
    if (need <= free + usableRam) return { where: "split", need, cardGb: n.card, spillGb: Math.max(0.05, n.card - room) };
    return { where: "none", need };
  }
  if (need <= usableRam) return { where: "cpu", need, cardGb: n.card, spillGb: n.card };
  return { where: "none", need };
}

// The share of the model's working weights that sits in the PC's memory.
function spillShare(place) {
  if (place.where === "gpu") return 0;
  if (place.where === "cpu") return 1;
  return Math.min(1, Math.max(0, place.spillGb) / Math.max(0.1, place.cardGb));
}

// Writing speed, tokens a second. A token is about three quarters of a word.
export function estimateTokS(model, hw, place, family) {
  if (place.where === "none") return 0;
  return rawSpeeds(model, hw, place).write * correction(model, place.where, family).write;
}

// Reading speed for a page, tokens a second.
export function estimatePrefill(model, hw, place, family) {
  if (place.where === "none") return 0;
  return rawSpeeds(model, hw, place).read * correction(model, place.where, family).read;
}

// Seconds for one typical answer about a page.
export function turnSeconds(tokS, prefill, where) {
  if (!tokS || !prefill) return Infinity;
  return (where === "cpu" ? PROMPT_TOKENS_CPU : PROMPT_TOKENS) / prefill + REPLY_TOKENS / tokS;
}

export function speedWords(seconds) {
  if (seconds <= 6) return "fast";
  if (seconds <= COMFORT_SECONDS) return "comfortable";
  if (seconds <= 30) return "a little slow";
  if (seconds <= 90) return "slow";
  return "very slow";
}

// The settings TizCat suggests for one model on this PC.
export function settingsFor(model, hw) {
  let chosen = null;
  const smallest = placement(model, hw, 4096);
  if (smallest.where === "none") return null;
  for (const ctx of CTX_STEPS) {
    if (ctx > (Number(model.ctx_max) || 32768)) continue;
    // On the processor a long context mostly costs waiting time, so stop at
    // 16K; split across card and memory, every extra token of context pushes
    // more of the model off the card, so stop at 8K.
    if (smallest.where === "cpu" && ctx > 16384) continue;
    if (smallest.where === "split" && ctx > 8192) continue;
    const p = placement(model, hw, ctx);
    // Never trade "all on the graphics card" for a longer memory.
    if (p.where === smallest.where) { chosen = { ctx, place: p }; break; }
  }
  if (!chosen) chosen = { ctx: 4096, place: smallest };
  const cores = Number(hw && hw.cores) || 0;
  return {
    ctx: chosen.ctx,
    where: chosen.place.where,
    gpu: chosen.place.where === "cpu" ? "off" : "auto",
    threads: cores > 0 ? Math.min(cores, 16) : 0,
    need_gb: Math.round(chosen.place.need * 10) / 10,
  };
}

// How much a model's answers are worth, less the waiting. Waiting up to
// about 8 seconds costs nothing; after that every doubling costs 1.5 points
// of quality (TizCat's 1-10 scale), and past 30 seconds even more. A model
// that reads pictures (and passed the picture check) gets half a point.
export function score(row) {
  const m = row.model;
  const sees = m.vision && !(m.tested && m.tested.checks && m.tested.checks.vision === false);
  const s = row.seconds;
  const wait = s <= 8 ? 0 : 1.5 * Math.log2(s / 8) + Math.max(0, (s - 30) / 15);
  return (Number(m.quality) || 0) + (sees ? 0.5 : 0) - wait;
}

// Every model in the catalog, judged for this PC, best first; and the pick.
export function judge(catalog, hw) {
  const models = (catalog && catalog.models) || [];
  const families = {};
  for (const m of models) (families[m.family] = families[m.family] || []).push(m);
  const disk = Number(hw && hw.disk_free_gb);
  const rows = models.map((m) => {
    const s = settingsFor(m, hw);
    // Room to download it, plus one part (2 GB) while the parts are joined.
    const diskNeed = fileGiB(m.download_gb) + 2;
    const diskOk = !Number.isFinite(disk) || disk >= diskNeed;
    if (!s) {
      return { id: m.id, model: m, fits: false, diskOk, diskNeed, seconds: Infinity, score: -Infinity,
               why: "Too big for this PC's memory." };
    }
    const place = placement(m, hw, s.ctx);
    const fam = families[m.family];
    const tokS = estimateTokS(m, hw, place, fam);
    const prefill = estimatePrefill(m, hw, place, fam);
    const seconds = turnSeconds(tokS, prefill, place.where);
    const row = {
      id: m.id, model: m, fits: diskOk, diskOk, diskNeed, settings: s,
      tokS: Math.round(tokS), wordsS: Math.round(tokS * 0.75), prefill: Math.round(prefill),
      seconds: Math.round(seconds), speed: speedWords(seconds),
      comfortable: seconds <= COMFORT_SECONDS,
      why: !diskOk ? `Needs about ${Math.ceil(diskNeed)} GB of free disk space.` : whereWords(s.where),
    };
    row.score = row.fits ? score(row) : -Infinity;
    return row;
  });
  rows.sort((a, b) => (b.fits - a.fits) || (b.score - a.score));
  const pick = rows.find((r) => r.fits) || null;
  return { rows, pick };
}

export function whereWords(where) {
  return {
    gpu: "Runs fully on your graphics card.",
    split: "Runs partly on your graphics card and partly in your PC's memory.",
    cpu: "Runs on your processor and memory.",
    none: "Too big for this PC.",
  }[where] || "";
}

// What the person typed, in the helper's shape. gpuKind: "none" (built-in
// graphics or not sure) or "card" with gpuGb of its own memory.
export function manualHardware({ ramGb, gpuKind, gpuGb, diskGb }) {
  const hw = { ram_gb: Number(ramGb) || 8, gpus: [], source: "manual" };
  if (gpuKind === "card" && Number(gpuGb) > 0) {
    hw.gpus.push({ name: "Graphics card", vram_gb: Number(gpuGb), dedicated: true });
  }
  if (Number(diskGb) > 0) hw.disk_free_gb = Number(diskGb);
  return hw;
}

// One line about the PC, for the panel.
export function describeHardware(hw) {
  if (!hw) return "";
  const bits = [];
  if (hw.ram_gb) bits.push(`${Math.round(hw.ram_gb)} GB memory`);
  const g = bestGpu(hw);
  if (g) bits.push(`${g.name && g.name !== "Graphics card" ? g.name + " " : "graphics card "}(${Math.round(g.vram_gb)} GB)`);
  else bits.push("no separate graphics card");
  if (hw.disk_free_gb !== undefined && Number.isFinite(Number(hw.disk_free_gb))) bits.push(`${Math.round(hw.disk_free_gb)} GB free disk`);
  return bits.join(", ");
}
