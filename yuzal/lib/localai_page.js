// The page as text for the local model: Jeep's _format_page_state
// (files\webd_chat.py), unchanged in what it says, so the local engine sees
// the page the way the other engines did.
const MAX_TEXT_CHARS = 3500;
const MAX_HEADINGS = 20;
const MAX_LINKS = 35;
const MAX_BUTTONS = 25;
const MAX_INPUTS = 25;
const MAX_IMAGES = 12;

const q = (s) => JSON.stringify(String(s == null ? "" : s));
const first = (arr, n) => (Array.isArray(arr) ? arr.slice(0, n) : []);

export function pageText(ps) {
  if (!ps || typeof ps !== "object") return "(no page snapshot)";
  const out = [];
  out.push(`URL:   ${ps.url || "?"}`);
  out.push(`Title: ${ps.title || "?"}`);
  const text = String(ps.text || "").trim();
  if (text) {
    out.push("Visible text (truncated):");
    out.push(text.slice(0, MAX_TEXT_CHARS));
  }
  const headings = first(ps.headings, MAX_HEADINGS);
  if (headings.length) {
    out.push("Headings:");
    for (const h of headings) out.push(`  [${h.tag || "?"}] ${String(h.text || "").slice(0, 140)}`);
  }
  const overlays = first(ps.overlays, 8);
  if (overlays.length) {
    out.push("Detected overlays/modals (DISMISS without asking):");
    for (const ov of overlays) out.push(`  sel=${ov.selector || "?"}  text=${q(String(ov.text || "").slice(0, 120))}`);
  }
  const dialogs = first(ps.dialogs, 6);
  if (dialogs.length) {
    out.push("Recently-suppressed native dialogs (already handled, FYI only):");
    for (const d of dialogs) out.push(`  [${d.kind}] ${q(String(d.message || "").slice(0, 120))}`);
  }
  const elements = Array.isArray(ps.elements) ? ps.elements : [];
  if (elements.length) {
    out.push(`ELEMENTS (${elements.length}): click/fill these by index:`);
    for (const e of elements.slice(0, 150)) {
      const extra = e.type ? ` type=${e.type}` : "";
      out.push(`  [${e.index}] ${e.role || "?"}${extra}  ${q(String(e.name || "").trim().slice(0, 80))}  @(${e.x},${e.y})`);
    }
  } else {
    const links = first(ps.links, MAX_LINKS);
    if (links.length) {
      out.push(`Links (${links.length}):`);
      for (const l of links) out.push(`  sel=${l.selector || "?"}  text=${q(String(l.text || "").trim().slice(0, 80))}  href=${String(l.href || "").slice(0, 90)}`);
    }
    const buttons = first(ps.buttons, MAX_BUTTONS);
    if (buttons.length) {
      out.push(`Buttons (${buttons.length}):`);
      for (const b of buttons) out.push(`  sel=${b.selector || "?"}  text=${q(String(b.text || "").trim().slice(0, 80))}`);
    }
    const inputs = first(ps.inputs, MAX_INPUTS);
    if (inputs.length) {
      out.push(`Inputs (${inputs.length}):`);
      for (const i of inputs) out.push(`  sel=${i.selector || "?"}  type=${i.type || "?"}  name=${q(i.name || "")}  placeholder=${q(String(i.placeholder || "").slice(0, 60))}`);
    }
  }
  const images = first(ps.images, MAX_IMAGES);
  if (images.length) {
    out.push(`Images (${images.length}):`);
    for (const im of images) out.push(`  alt=${q(String(im.alt || "").slice(0, 80))}  src=${String(im.src || "").slice(0, 90)}`);
  }
  return out.join("\n");
}
