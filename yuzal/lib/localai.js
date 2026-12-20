// Yuzal's local AI: the model on this PC, with no Python and nothing sent out.
//
// Two parts do the work:
//   - TizCat's Local AI helper (tizcat\localai, a small Windows program that
//     Chromium starts for Yuzal through native messaging) checks the PC,
//     installs the engine and models from TizCat's catalog, and starts the
//     engine (llama.cpp) on 127.0.0.1 with a random key;
//   - this file talks to that engine directly, with the short prompt that
//     works for small models (it was Jeep's webd_local.py).
import { pageText } from "./localai_page.js";

export const HOST = "com.tizcat.localai";
export const EXPLAINER = "https://www.tizcat.com/local-ai";

// One request to the helper. Never throws: {ok:false, error, missing} when
// the helper is not installed or not registered.
export function helper(cmd, args = {}) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(HOST, { cmd, ...args }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) {
          const msg = String(err.message || err);
          resolve({ ok: false, error: msg, missing: /not found|not exist|forbidden|native messaging host/i.test(msg) });
        } else {
          resolve(resp || { ok: false, error: "The Local AI helper did not answer." });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: String((e && e.message) || e), missing: true });
    }
  });
}

// ---------------------------------------------------------------------------
// Which model, with which settings (kept in chrome.storage.local)
// ---------------------------------------------------------------------------
const PREFS_KEY = "localAi";

export async function prefs() {
  const got = await chrome.storage.local.get(PREFS_KEY);
  return got[PREFS_KEY] || {};
}

export async function savePrefs(patch) {
  const cur = await prefs();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ [PREFS_KEY]: next });
  return next;
}

// ---------------------------------------------------------------------------
// Effort: how long the model may think before it answers
// ---------------------------------------------------------------------------
// Qwen3.5 and Gemma 4 have a thinking switch; the engine can also cap the
// thinking at a number of tokens for each question (thinking_budget_tokens),
// which gives the in-between levels. gpt-oss always thinks a little and takes
// three named levels instead. Deep thinking is capped too: a small model left
// to think freely went on for over 3,000 tokens without answering in a test.
export const THINK_BUDGET = { low: 512, medium: 1536, high: 4096 };
const ANSWER_TOKENS = 1200;

// The choices for the Effort list, for one installed model's catalog entry.
export function effortChoices(entry) {
  const e = entry || {};
  if (e.reasoning_levels) {
    return [["low", "think a little"], ["medium", "think more"], ["high", "think deeply"]];
  }
  if (e.thinking === false) return [["", "no thinking"]];
  return [["", "no thinking"], ["low", "think a little"], ["medium", "think more"], ["high", "think deeply"]];
}

// A saved effort that a model does not offer becomes its nearest choice.
export function nearestEffort(entry, value) {
  const offered = effortChoices(entry).map((c) => c[0]);
  const v = String(value || "").toLowerCase();
  if (offered.includes(v)) return v;
  if (["xhigh", "max"].includes(v) && offered.includes("high")) return "high";
  return offered[0];
}

// What to add to the request for that effort, and room for the answer.
export function thinkingPlan(entry, effort) {
  const e = entry || {};
  const level = nearestEffort(e, effort);
  if (e.reasoning_levels) {
    const think = { low: 800, medium: 2400, high: 6000 }[level] || 800;
    return { fields: { reasoning_effort: level || "low" }, max_tokens: ANSWER_TOKENS + think, level };
  }
  if (!e.thinking_switch) return { fields: {}, max_tokens: ANSWER_TOKENS, level };
  if (!level) return { fields: { chat_template_kwargs: { enable_thinking: false } }, max_tokens: ANSWER_TOKENS, level };
  const budget = THINK_BUDGET[level];
  return {
    fields: { chat_template_kwargs: { enable_thinking: true }, thinking_budget_tokens: budget },
    max_tokens: ANSWER_TOKENS + budget,
    level,
  };
}

// ---------------------------------------------------------------------------
// Reads: what Yuzal reads of the page
// ---------------------------------------------------------------------------
//   auto  the page's text; OCR as well when the page has almost no text of
//         its own (a scanned document, a picture of text); and a screenshot
//         for a model that sees pictures when the person asks how something
//         looks
//   text  the page's text only
//   ocr   the words Windows reads off a screenshot of the visible page, with
//         the page's buttons and links so Yuzal can still act
//   both  the page's text and the OCR text
export const READS = [
  ["auto", "auto"],
  ["text", "page text"],
  // "ocr" and "both" are shown as "image": OCR is a word for specialists.
  ["ocr", "image"],
  ["both", "text + image"],
];
const SHORT_PAGE_CHARS = 200;

export function normalReads(value) {
  return READS.some((r) => r[0] === value) ? value : "auto";
}

// Whether to run OCR this turn, for a reads choice and the page's own text.
export function wantsOcr(reads, pageState) {
  const r = normalReads(reads);
  if (r === "ocr" || r === "both") return true;
  if (r === "text") return false;
  return String((pageState && pageState.text) || "").trim().length < SHORT_PAGE_CHARS;
}

// Text in a screenshot, read by Windows (through the helper). {ok, text, ms}
// or {ok:false, error}.
export async function ocr(b64) {
  if (!b64) return { ok: false, error: "no screenshot" };
  return helper("ocr", { image: b64 });
}

// The settings to start a model with: what the person chose for it, else
// what was suggested for it, else safe defaults.
export async function settingsFor(id) {
  const p = await prefs();
  const s = (p.settings && p.settings[id]) || {};
  return { ctx: s.ctx || 8192, gpu: s.gpu || "auto", threads: s.threads || 0 };
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------
let server = null;          // {port, key, model, vision, ...} from the helper
let starting = null;        // the start in flight, shared by everyone waiting

async function healthy(s) {
  if (!s || !s.port) return false;
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}/health`, { cache: "no-store", signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

// The engine running `id`, started if needed. Returns the helper's answer
// ({ok, port, key, ...} or {ok:false, error}).
export async function ensureServer(id, onStatus) {
  if (!id) return { ok: false, error: "No local model is chosen yet." };
  if (server && server.model === id && await healthy(server)) return { ok: true, ...server };
  if (starting && starting.id === id) return starting.promise;
  const run = (async () => {
    const s = await settingsFor(id);
    const st = await helper("status");
    const cur = st.ok && st.server;
    // Already running with these settings (it may have been started by
    // another Yuzal window, or before the panel was reopened).
    if (cur && cur.model === id && Number(cur.ctx) === Number(s.ctx) &&
        (cur.gpu_wanted || "auto") === s.gpu && Number(cur.threads || 0) === Number(s.threads || 0) &&
        await healthy(cur)) {
      server = cur;
      return { ok: true, ...server };
    }
    if (onStatus) onStatus("loading the model…");
    const res = await helper("start", { id, ctx: s.ctx, gpu: s.gpu, threads: s.threads });
    if (res.ok) server = res;
    return res;
  })();
  starting = { id, promise: run };
  try { return await run; } finally { starting = null; }
}

export function forgetServer() { server = null; }

export async function stopServer() {
  server = null;
  return helper("stop");
}

async function complete(s, body, signal) {
  const r = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.key}` },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`the local engine answered ${r.status}: ${t.slice(0, 200)}`);
  }
  return r.json();
}

// ---------------------------------------------------------------------------
// One turn (the same decision shape as every other engine)
// ---------------------------------------------------------------------------
const LANG_FULL = { en: "English", fa: "Persian (Farsi, in the Persian alphabet)", es: "Spanish" };
const THINK_RE = /<think>[\s\S]*?<\/think>/gi;

// A short prompt. Small models handed the long cloud prompt plus a whole
// page tend to echo the page back as JSON instead of answering.
export const SYSTEM_PROMPT =
  "You are Yuzal, a friendly AI assistant living in a web browser. You can " +
  "chat with the user and, when they ask, control the current web page.\n\n" +
  "Reply with EXACTLY ONE JSON object and NOTHING else, in this shape:\n" +
  '{"message_to_user": "<your reply in plain natural language>", ' +
  '"reply_lang": "en", "actions": []}\n\n' +
  "RULES:\n" +
  "- message_to_user is ALWAYS plain language for the user. NEVER put JSON, " +
  "page links, CSS selectors, lists of page elements, or raw data inside it.\n" +
  "- For greetings, questions, summaries, or any conversation: just answer in " +
  'message_to_user and set "actions": [].\n' +
  "- Add actions ONLY when the user clearly asks you to DO something on the " +
  "page (open a site, click, fill a field, scroll). When unsure, do nothing " +
  "and just reply. Never invent actions for a simple chat message.\n\n" +
  'If you must act, each action is {"name": "<action>", "args": {...}}:\n' +
  '  click_index {"index": <int>}           BEST: click numbered element from ELEMENTS\n' +
  '  fill_index  {"index": <int>, "value": "<text>"}   type into numbered field\n' +
  '  navigate {"url": "https://..."}        open a URL in this tab\n' +
  '  new_tab  {"url": "https://..."}        open a URL in a new tab\n' +
  '  click    {"text": "<link/button text>"} or {"selector": "<css>"}\n' +
  '  fill     {"selector": "<css>", "value": "<text>"}\n' +
  '  key      {"key": "Enter"}\n' +
  '  scroll   {"direction": "down"|"up"|"top"|"bottom"}\n' +
  '  click_xy {"x": <int>, "y": <int>}      click a spot you SEE in the screenshot\n' +
  "PREFER click_index/fill_index using the numbers in the ELEMENTS list: it is " +
  "the most reliable. Use exact selectors/text from the snapshot otherwise. " +
  "Keep actions minimal.\n" +
  'For "go to X" / "open X", build the URL (add https:// and .com if ' +
  "needed) and use navigate.\n\n" +
  "EXAMPLES:\n" +
  'User: "hi"  ->  {"message_to_user": "Hi! How can I help?", "reply_lang": "en", "actions": []}\n' +
  'User: "what is this page about?"  ->  {"message_to_user": "<short summary from the snapshot>", "reply_lang": "en", "actions": []}\n' +
  'User: "go to bbc.com"  ->  {"message_to_user": "Opening BBC.", "reply_lang": "en", "actions": [{"name": "navigate", "args": {"url": "https://bbc.com"}}]}\n\n' +
  "When a SCREENSHOT is attached you can SEE the page: use it to answer visual " +
  "questions (images, charts, colors, layout, game boards).";

export function extractJson(text) {
  const cleaned = String(text || "").replace(/^```(?:json)?\s*|\s*```$/gm, "").trim();
  const a = cleaned.indexOf("{"), b = cleaned.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object");
  return JSON.parse(cleaned.slice(a, b + 1));
}

// A model's raw reply as {message_to_user, actions}, never a raw JSON blob.
// null when no human message can be recovered (then a plain retry).
export function parseDecision(content) {
  if (!content) return null;
  try {
    const d = extractJson(content);
    if (d && typeof d === "object") {
      const msg = String(d.message_to_user || "").trim();
      const acts = Array.isArray(d.actions) ? d.actions : [];
      if (msg) return { message_to_user: msg, actions: acts };
      if (acts.length) return { message_to_user: "", actions: acts };
    }
  } catch { /* fall through */ }
  const m = content.match(/"message_to_user"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (m) {
    try { return { message_to_user: JSON.parse('"' + m[1] + '"'), actions: [] }; }
    catch { return { message_to_user: m[1], actions: [] }; }
  }
  const t = content.trim();
  if (t.startsWith("{") || t.startsWith("[") || (t.match(/"/g) || []).length > 6) return null;
  return { message_to_user: t.slice(0, 1500), actions: [] };
}

// Shrink a screenshot for a small model: fewer pixels is much quicker to
// read, and the click mapping uses the size that was actually sent.
async function shrink(b64, maxW = 1280, maxH = 1600) {
  try {
    const blob = await (await fetch("data:image/png;base64," + b64)).blob();
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, maxW / bmp.width, maxH / bmp.height);
    const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    const buf = new Uint8Array(await out.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { url: "data:image/jpeg;base64," + btoa(bin), width: w, height: h };
  } catch {
    return null;
  }
}

// The page part of the question, for a reads choice: the page's own text,
// the OCR text, or both. With OCR alone, the page's prose is left out, but
// its buttons, links and fields stay, so Yuzal can still act on it.
export function pageForModel(pageState, reads, ocrText, caps) {
  const r = normalReads(reads);
  const ps = pageState || {};
  const ocrPart = String(ocrText || "").trim();
  const ownText = r === "ocr" ? pageText({ ...ps, text: "", headings: [] }) : pageText(ps);
  let page = ownText;
  if (page.length > caps.page) page = page.slice(0, caps.page) + "\n…(page snapshot trimmed for speed)";
  if (ocrPart && r !== "text") {
    let o = ocrPart;
    if (o.length > caps.ocr) o = o.slice(0, caps.ocr) + "\n…(OCR text trimmed for speed)";
    page += "\n\nTEXT ON SCREEN, read from a screenshot by OCR (it may have small mistakes):\n" + o;
  }
  return page;
}

// opts: {text, pageState, lastResults, pageChange, history, replyIn,
//        screenshotB64, effort, attachments, reads, ocrText,
//        model (catalog entry or info)}
export async function decide(opts, onStatus) {
  const replyIn = LANG_FULL[opts.replyIn] ? opts.replyIn : "en";
  const id = opts.modelId;
  const s = await ensureServer(id, onStatus);
  if (!s.ok) {
    return {
      reasoning: "local-error", reply_lang: replyIn, needs_followup: false, actions: [],
      message_to_user: "The local model could not start: " + (s.error || "unknown error")
        + " Open Yuzal's model list to check it, or pick a smaller model.",
    };
  }
  const entry = opts.modelEntry || {};
  const sees = !!opts.screenshotB64 && !!s.vision;

  let system = SYSTEM_PROMPT +
    `\n\n*** Write message_to_user in ${LANG_FULL[replyIn]}; set reply_lang to "${replyIn}". ` +
    "For Persian use the Persian alphabet. Reply with ONLY the JSON object, no <think> text. ***";
  if (opts.memory) system += "\n\n" + opts.memory;

  // On a processor, reading is the slow half of a turn (measured: about 40
  // tokens a second for a 4B model, against 600 or more on a graphics card),
  // so the page is cut shorter there.
  const onCpu = s.engine === "cpu";
  const page = pageForModel(opts.pageState, opts.reads, opts.ocrText, {
    page: onCpu ? 1800 : sees ? 2500 : 3500,
    ocr: onCpu ? 1500 : 3000,
  });
  const parts = ["USER MESSAGE:", opts.text, "", "=".repeat(40), "CURRENT PAGE:", page];
  if (opts.pageChange) parts.push("", "=".repeat(40), opts.pageChange);
  if (opts.lastResults && opts.lastResults.length) {
    parts.push("", "RESULTS OF YOUR LAST ACTIONS:", ...opts.lastResults.slice(-8).map((r) => "  - " + r));
  }
  if (opts.attachments && opts.attachments.length) {
    let a = opts.attachments.map((f, i) => `--- File ${i + 1}: ${f.name} ---\n${String(f.content || "").slice(0, 4000)}`).join("\n");
    if (a.length > 4000) a = a.slice(0, 4000) + "\n…(attachment trimmed)";
    parts.push("", "ATTACHED FILES:", a);
  }

  let image = null;
  if (sees) {
    image = await shrink(opts.screenshotB64);
    if (image) {
      parts.push("", "A SCREENSHOT of what is on screen right now (the visible part of the page) is " +
        `attached: look at it to SEE the page. Its pixel size is ${image.width} x ${image.height}; ` +
        "for click_xy give coordinates in that image's pixel space.");
    }
  }
  parts.push("", "Reply ONLY with the JSON object.");
  const userText = parts.join("\n");

  const messages = [{ role: "system", content: system }];
  for (const turn of (opts.history || []).slice(-4)) {
    messages.push({ role: turn.role === "assistant" ? "assistant" : "user", content: String(turn.content || "").slice(0, 500) });
  }
  messages.push(image
    ? { role: "user", content: [{ type: "text", text: userText }, { type: "image_url", image_url: { url: image.url } }] }
    : { role: "user", content: userText });

  // Thinking: off unless asked for under Effort, and capped by its level. It
  // is the largest single cost of a local turn, and the answer leaves it out.
  const plan = thinkingPlan(entry, opts.effort);
  const body = { messages, temperature: 0.3, max_tokens: plan.max_tokens, ...plan.fields };

  if (onStatus) onStatus("thinking (on this PC)…");
  let content = "";
  try {
    const d = await complete(s, body, opts.signal);
    content = ((d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "");
  } catch (e) {
    forgetServer();
    return {
      reasoning: "local-error", reply_lang: replyIn, needs_followup: false, actions: [],
      message_to_user: "The local model stopped answering (" + ((e && e.message) || e) + "). Send the message again to restart it.",
    };
  }
  content = content.replace(THINK_RE, "").trim();
  let decision = parseDecision(content);

  if (!decision) {
    // Junk instead of an answer: one plain-text try, so the person still
    // gets a clean reply.
    try {
      const retry = await complete(s, {
        messages: [
          { role: "system", content: `You are Yuzal, a friendly assistant. Answer the user in ${LANG_FULL[replyIn]} in 1-3 short sentences of plain text. Do NOT output JSON, code, or page data.` },
          { role: "user", content: opts.text },
        ],
        temperature: 0.3, max_tokens: 400,
        ...(entry.thinking_switch && !entry.reasoning_levels ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        ...(entry.reasoning_levels ? { reasoning_effort: "low" } : {}),
      }, opts.signal);
      const t = (retry.choices[0].message.content || "").replace(THINK_RE, "").trim();
      decision = { message_to_user: t || "Sorry, I didn't catch that. Could you rephrase?", actions: [] };
    } catch {
      decision = { message_to_user: "Sorry, I didn't catch that. Could you rephrase?", actions: [] };
    }
  }
  decision.reasoning = `local:${id}`;
  decision.reply_lang = replyIn;
  decision.needs_followup = false;          // one step at a time, as before
  if (!Array.isArray(decision.actions)) decision.actions = [];
  if (image) decision.vision_image = { width: image.width, height: image.height };
  if (opts.screenshotB64 && !s.vision && opts.wantedVision) {
    decision.message_to_user = (decision.message_to_user || "").trimEnd() +
      " (This model cannot see pictures, so I answered from the page's text.)";
  }
  return decision;
}
