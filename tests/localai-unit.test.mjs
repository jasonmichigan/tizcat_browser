// Yuzal's local AI decisions that need no browser and no model: which model
// suits which PC and with which settings, how a model's reply is read, and
// the page as the model sees it.
//
//   node --test tizcat/tests/localai-unit.test.mjs
//
// It uses TizCat's real catalog (localai/catalog.json, the copy of what is
// published), with the sizes, memory and speeds measured on the test PC
// (localai/MODELS_TESTED.md), so the suggestions are the ones TizCat shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const lib = new URL("../yuzal/lib/", import.meta.url);
const pick = await import(new URL("localai_pick.js", lib));
const localai = await import(new URL("localai.js", lib));
const page = await import(new URL("localai_page.js", lib));
const catalog = JSON.parse(readFileSync(new URL("../localai/catalog.json", import.meta.url), "utf8"));
const model = (id) => catalog.models.find((m) => m.id === id);

// The test PC, as the helper reported it.
const testPc = { ram_gb: 31.6, cores: 20, disk_free_gb: 240,
  gpus: [{ name: "Intel(R) UHD Graphics", vram_gb: 0.1, dedicated: false },
         { name: "NVIDIA RTX 2000 Ada Generation Laptop GPU", vram_gb: 7.8, dedicated: true }] };

test("the catalog has the three families, each file with a fingerprint and an allowed address", () => {
  const ids = catalog.models.map((m) => m.id);
  for (const fam of ["qwen3.5-", "gemma-4-", "gpt-oss-"]) assert.ok(ids.some((i) => i.startsWith(fam)), fam);
  const prefix = "https://github.com/jasonmichigan/tizcat-models/releases/download/";
  for (const item of [...catalog.engines, ...catalog.models.flatMap((m) => m.files)]) {
    assert.match(item.sha256, /^[0-9a-f]{64}$/);
    const parts = item.parts || [item];
    assert.equal(parts.reduce((s, p) => s + p.size, 0), item.size, item.name);
    for (const p of parts) {
      assert.ok(p.url.startsWith(prefix), p.url);
      assert.ok(p.size < 2 ** 31, `${p.url} is over GitHub's 2 GiB limit`);
    }
  }
});

test("on the test PC: Qwen3.5 9B fits on the 8 GB card, Gemma 4 12B does not", () => {
  const s9 = pick.settingsFor(model("qwen3.5-9b"), testPc);
  assert.equal(s9.where, "gpu");
  assert.equal(s9.gpu, "auto");
  assert.equal(s9.threads, 16);
  assert.ok(s9.ctx >= 16384, "a model that fits gets a long memory");
  const s12 = pick.settingsFor(model("gemma-4-12b"), testPc);
  assert.equal(s12.where, "split");
  assert.ok(s12.ctx <= 8192, "a split model keeps its context short");
});

test("on the test PC the guesses are near what was measured", () => {
  const { rows } = pick.judge(catalog, testPc);
  const near = (id, field, measured, tolerance) => {
    const r = rows.find((x) => x.id === id);
    const v = r[field];
    assert.ok(Math.abs(v - measured) <= measured * tolerance, `${id} ${field}: guessed ${v}, measured ${measured}`);
  };
  for (const id of ["qwen3.5-4b", "qwen3.5-9b", "gemma-4-e4b", "gemma-4-12b"]) {
    const s = model(id).tested.speed.vulkan;
    near(id, "tokS", s.write_tok_s, 0.35);
  }
});

test("the test PC gets a strong model that answers quickly, all on its card", () => {
  const { pick: best } = pick.judge(catalog, testPc);
  assert.ok(best && best.comfortable, "the suggestion must answer within about 15 seconds");
  assert.ok(best.model.quality >= 7, `suggested ${best.id}`);
  assert.ok(best.seconds <= 15, `${best.id}: ${best.seconds} s`);
});

test("an 8 GB laptop with built-in graphics gets a small model on the processor", () => {
  const hw = { ram_gb: 8, gpus: [{ name: "Intel Iris Xe", vram_gb: 0.1, dedicated: false }], disk_free_gb: 60, cores: 4 };
  const { pick: best, rows } = pick.judge(catalog, hw);
  assert.ok(best, "something must be suggested");
  assert.ok(best.model.download_gb <= 4, `suggested ${best.id}`);
  assert.equal(best.settings.where, "cpu");
  assert.equal(best.settings.gpu, "off");
  assert.ok(best.settings.ctx <= 16384, "no long context on a processor");
  for (const big of ["gemma-4-26b-a4b", "gpt-oss-20b", "gemma-4-12b"]) {
    assert.equal(rows.find((r) => r.id === big).fits, false, `${big} cannot fit in 8 GB`);
  }
});

test("a PC with 4 GB of memory gets no suggestion rather than a model that cannot run", () => {
  const { pick: best } = pick.judge(catalog, { ram_gb: 4, gpus: [], disk_free_gb: 50 });
  assert.equal(best, null);
});

test("a 24 GB graphics card gets Gemma 4 26B fully on the card", () => {
  const hw = { ram_gb: 64, gpus: [{ name: "RTX 4090", vram_gb: 24, dedicated: true }], disk_free_gb: 500, cores: 16 };
  const { pick: best } = pick.judge(catalog, hw);
  assert.equal(best.id, "gemma-4-26b-a4b");
  assert.equal(best.settings.where, "gpu");
  assert.ok(["fast", "comfortable"].includes(best.speed), best.speed);
});

test("a 16 GB laptop without a graphics card gets a model it can run, and is told it is slowish", () => {
  const hw = { ram_gb: 16, gpus: [], disk_free_gb: 300, cores: 12 };
  const { pick: best } = pick.judge(catalog, hw);
  assert.ok(best, "something must be suggested");
  assert.equal(best.settings.where, "cpu");
  assert.ok(Number.isFinite(best.seconds) && best.seconds > 0);
});

test("too little disk space rules a model out and says how much is needed", () => {
  const hw = { ...testPc, disk_free_gb: 5 };
  const { rows, pick: best } = pick.judge(catalog, hw);
  const q9 = rows.find((r) => r.id === "qwen3.5-9b");
  assert.equal(q9.fits, false);
  assert.match(q9.why, /free disk space/);
  assert.ok(!best || best.model.download_gb + 2 <= 5, "the pick must fit on the disk");
});

test("details typed by hand give the same shape as the PC check", () => {
  const hw = pick.manualHardware({ ramGb: "16", gpuKind: "card", gpuGb: "8", diskGb: "40" });
  assert.deepEqual(hw, { ram_gb: 16, gpus: [{ name: "Graphics card", vram_gb: 8, dedicated: true }], source: "manual", disk_free_gb: 40 });
  assert.equal(pick.manualHardware({ ramGb: 8, gpuKind: "none", gpuGb: 8 }).gpus.length, 0);
  assert.match(pick.describeHardware(hw), /16 GB memory, graphics card \(8 GB\), 40 GB free disk/);
  const { pick: best } = pick.judge(catalog, hw);
  assert.ok(best && best.comfortable);
});

test("a model's reply is read as one decision, never shown as raw JSON", () => {
  assert.deepEqual(localai.parseDecision('{"message_to_user": "Hi!", "reply_lang": "en", "actions": []}'),
    { message_to_user: "Hi!", actions: [] });
  assert.deepEqual(localai.parseDecision('```json\n{"message_to_user": "Opening BBC.", "actions": [{"name": "navigate", "args": {"url": "https://bbc.com"}}]}\n```'),
    { message_to_user: "Opening BBC.", actions: [{ name: "navigate", args: { url: "https://bbc.com" } }] });
  // Broken JSON around a real message: the message is kept.
  assert.equal(localai.parseDecision('{"message_to_user": "It is a sample page", "actions": [ {broken').message_to_user,
    "It is a sample page");
  // Plain prose is fine; a page dumped as JSON is not, and asks for a retry.
  assert.equal(localai.parseDecision("Sure, it is a sample page.").message_to_user, "Sure, it is a sample page.");
  assert.equal(localai.parseDecision('[{"index": 1, "role": "link"}, {"index": 2, "role": "link"}]'), null);
  assert.equal(localai.parseDecision(""), null);
});

test("the page reaches the model as the other engines saw it", () => {
  const t = page.pageText({ url: "https://example.com/", title: "Example Domain", text: "Example Domain text",
    elements: [{ index: 0, role: "link", name: "More information...", x: 320, y: 240 }] });
  assert.match(t, /^URL: {3}https:\/\/example\.com\//);
  assert.match(t, /ELEMENTS \(1\): click\/fill these by index:/);
  assert.match(t, /\[0\] link {2}"More information\.\.\." {2}@\(320,240\)/);
  assert.equal(page.pageText(null), "(no page snapshot)");
});

test("Effort offers each model the levels it really has", () => {
  const qwen = model("qwen3.5-9b"), gemma = model("gemma-4-12b"), oss = model("gpt-oss-20b");
  const values = (m) => localai.effortChoices(m).map((c) => c[0]);
  assert.deepEqual(values(qwen), ["", "low", "medium", "high"]);
  assert.deepEqual(values(gemma), ["", "low", "medium", "high"]);
  // gpt-oss always thinks a little: no "no thinking" level.
  assert.deepEqual(values(oss), ["low", "medium", "high"]);
  // Before a model is installed, the usual four.
  assert.deepEqual(values(null), ["", "low", "medium", "high"]);
  // An old saved value lands on the nearest level a model has.
  assert.equal(localai.nearestEffort(qwen, "max"), "high");
  assert.equal(localai.nearestEffort(oss, ""), "low");
  assert.equal(localai.nearestEffort(qwen, "nonsense"), "");
});

test("each Effort level reaches the engine as a thinking switch, a cap, or a named level", () => {
  const qwen = model("qwen3.5-9b"), oss = model("gpt-oss-20b");
  const off = localai.thinkingPlan(qwen, "");
  assert.deepEqual(off.fields, { chat_template_kwargs: { enable_thinking: false } });
  let last = 0;
  for (const level of ["low", "medium", "high"]) {
    const p = localai.thinkingPlan(qwen, level);
    assert.equal(p.fields.chat_template_kwargs.enable_thinking, true);
    assert.equal(p.fields.thinking_budget_tokens, localai.THINK_BUDGET[level]);
    assert.ok(p.fields.thinking_budget_tokens > last, level);
    // Room for the answer after the thinking.
    assert.ok(p.max_tokens >= p.fields.thinking_budget_tokens + 1000, level);
    last = p.fields.thinking_budget_tokens;
  }
  for (const level of ["low", "medium", "high"]) {
    assert.deepEqual(localai.thinkingPlan(oss, level).fields, { reasoning_effort: level });
  }
  assert.deepEqual(localai.thinkingPlan(oss, "").fields, { reasoning_effort: "low" });
});

test("Reads decides when OCR runs and what the model is given", () => {
  const ps = { url: "https://example.com/", title: "Example", text: "Example Domain. This domain is for use in examples. ".repeat(6),
    headings: [{ tag: "h1", text: "Example Domain" }],
    elements: [{ index: 0, role: "link", name: "More information...", x: 320, y: 240 }] };
  const scan = { ...ps, text: "", headings: [] };
  assert.equal(localai.wantsOcr("text", scan), false);
  assert.equal(localai.wantsOcr("ocr", ps), true);
  assert.equal(localai.wantsOcr("both", ps), true);
  // Auto: OCR only when the page has almost no text of its own.
  assert.equal(localai.wantsOcr("auto", ps), false);
  assert.equal(localai.wantsOcr("auto", scan), true);
  assert.equal(localai.normalReads("bogus"), "auto");

  const caps = { page: 3500, ocr: 3000 };
  const ocrText = "INVOICE 2026-117\nTotal due: $48.20";
  const text = localai.pageForModel(ps, "text", ocrText, caps);
  assert.match(text, /This domain is for use in examples/);
  assert.doesNotMatch(text, /INVOICE/);
  const ocr = localai.pageForModel(ps, "ocr", ocrText, caps);
  assert.doesNotMatch(ocr, /This domain is for use in examples/);
  assert.match(ocr, /TEXT ON SCREEN, read from a screenshot by OCR/);
  assert.match(ocr, /Total due: \$48\.20/);
  // The buttons and links stay, so Yuzal can still act.
  assert.match(ocr, /\[0\] link {2}"More information\.\.\."/);
  const both = localai.pageForModel(ps, "both", ocrText, caps);
  assert.match(both, /This domain is for use in examples/);
  assert.match(both, /INVOICE 2026-117/);
  // Long OCR text is cut to its cap.
  const long = localai.pageForModel(ps, "ocr", "x".repeat(9000), { page: 3500, ocr: 1500 });
  assert.match(long, /OCR text trimmed for speed/);
  assert.ok(long.length < 3500 + 1500 + 300);
});
