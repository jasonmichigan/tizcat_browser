"""Write MODELS_TESTED.md from what test_models.py and bench_turn.py measured.

    python report_tests.py <staging> <out.md>
"""
import json
import os
import sys

STAGING, OUT = sys.argv[1], sys.argv[2]
tested = json.load(open(os.path.join(STAGING, "tested.json")))
bench = json.load(open(os.path.join(STAGING, "bench.json")))
src = json.load(open(os.path.join(STAGING, "sources.json")))
NAMES = {"qwen3.5-0.8b": "Qwen3.5 0.8B", "qwen3.5-2b": "Qwen3.5 2B", "qwen3.5-4b": "Qwen3.5 4B",
         "qwen3.5-9b": "Qwen3.5 9B", "gemma-4-e4b": "Gemma 4 E4B", "gemma-4-12b": "Gemma 4 12B",
         "gemma-4-26b-a4b": "Gemma 4 26B", "gpt-oss-20b": "gpt-oss 20B"}
yes = lambda v: "yes" if v else "**no**"

lines = [
    "# Local models, as tested",
    "",
    "Every model TizCat offers was loaded and checked on the test PC before it",
    "went into the catalog. Made by `test_models.py` and `bench_turn.py`;",
    "this page by `report_tests.py`.",
    "",
    "**Test PC:** Windows 11 laptop, Intel Core i7-14700HX (20 cores), 32 GB",
    "of memory, NVIDIA RTX 2000 Ada laptop graphics with 8 GB. **Engine:**",
    "llama.cpp b13099, the Vulkan build (graphics card) and the processor-only",
    "build. Files: the makers' originals, checked against Hugging Face's",
    "SHA-256 (`sources.json`).",
    "",
    "## The checks",
    "",
    "1. A plain question with thinking off: it must answer, with no thinking text.",
    "2. Yuzal's JSON reply to a question about a page (chat, no actions).",
    "3. Yuzal's JSON reply to \"go to bbc.com\" (it must produce a navigate action).",
    "4. A picture with the number 42 and a red circle (models that see).",
    "",
    "The checks use a shorter instruction than Yuzal sends, without its worked",
    "examples, so they are a little harder than real use.",
    "",
    "| Model | Plain answer | Page question | Action | Picture | Layers on the 8 GB card | Context memory per 1K tokens |",
    "|---|---|---|---|---|---|---|",
]
for m in src["models"]:
    t = tested.get(m["id"], {})
    if t.get("error"):
        lines.append(f"| {NAMES[m['id']]} | failed: {t['error']} | | | | | |")
        continue
    vis = yes(t["vision"]["ok"]) if "vision" in t else "does not see"
    m8 = t.get("memory_8k", {})
    lines.append(f"| {NAMES[m['id']]} | {yes(t['plain']['ok'])} | {yes(t['json_chat']['ok'])} | {yes(t['json_act']['ok'])} | "
                 f"{vis} | {m8.get('layers_on_gpu', '?')}{'' if not m8.get('fit_changed') else ' (rest in memory)'} | "
                 f"{t.get('kv_mb_per_1k')} MB |")
lines += [
    "",
    "## One Yuzal turn",
    "",
    "A page of about 3,700 tokens (a long news page with 90 links) and Yuzal's",
    "instructions in, a short JSON reply out; the second of two turns, without",
    "reusing the first one's work. Real pages are usually shorter: Yuzal sends at",
    "most 3,500 characters of a page (1,800 when the model runs on the processor).",
    "",
    "| Model | Graphics card: reads (tokens/s) | writes | seconds | Processor only: reads | writes | seconds |",
    "|---|---|---|---|---|---|---|",
]
for m in src["models"]:
    b = bench.get(m["id"])
    if not b:
        continue
    row = [NAMES[m["id"]]]
    for kind in ("vulkan", "cpu"):
        t = (b.get(kind) or {}).get("turn2") or (b.get(kind) or {}).get("turn1")
        row += [str(t["prefill_tok_s"]), str(t["tok_s"]), str(t["seconds"])] if t else ["", "", ""]
    lines.append("| " + " | ".join(row) + " |")
lines += [
    "",
    "Processor-only runs were stopped for Gemma 4 12B, and not made for Gemma",
    "4 26B and gpt-oss 20B, because the PC ran short of memory; Yuzal estimates",
    "those from the other models' measurements.",
    "",
    "Gemma 4 12B, Gemma 4 26B and gpt-oss 20B do not fit on the 8 GB card, so",
    "on the graphics-card engine part of them stays in the PC's memory.",
    "",
    "## What the checks found",
    "",
]
notes = {
    "qwen3.5-0.8b": ("Answers simple questions, but could not read the picture. With Yuzal's full prompt "
                     "(check_act.py) it acted on \"go to bbc.com\", which is one of that prompt's own examples, "
                     "but not on \"open wikipedia\". Offered only for very small PCs, and described as basic."),
    "qwen3.5-2b": ("Read the picture. With the short check prompt it declined to navigate; with Yuzal's full "
                   "prompt (check_act.py) it acted on both \"go to bbc.com\" and \"open wikipedia\" and "
                   "answered the page question with no action."),
    "gemma-4-26b-a4b": ("On the 8 GB card most of its experts stay in the PC's memory. It reads a long page well "
                        "(215 tokens a second) but short prompts slowly, so its first answers are the slowest."),
    "gpt-oss-20b": "Does not read pictures. Thinks before every answer (set to \"low\" unless Effort asks for more).",
}
for mid, n in notes.items():
    lines.append(f"- **{NAMES[mid]}:** {n}")
lines.append("")
open(OUT, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
print("wrote", OUT)
