"""Test every model in the staging folder on this PC before TizCat offers it.

    python test_models.py <staging> <engine dir> [model ids...]

For each model: loads it in llama.cpp's server (the Vulkan build, the one
TizCat uses on PCs with a graphics card), reads how much memory it takes at
two context sizes, then asks it three things the way Yuzal will:
  1. a plain question with thinking off (it must answer, with no thinking text);
  2. Yuzal's JSON decision format, once to chat and once to act (navigate);
  3. a picture with a number and a colored shape (models that see).
Writes <staging>/tested.json, read by make_catalog.py and MODELS_TESTED.md.
"""
import base64
import io
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request

STAGING, ENGINE = sys.argv[1], sys.argv[2]
ONLY = set(sys.argv[3:])
SERVER = os.path.join(ENGINE, "llama-server.exe")

YUZAL_PROMPT = (
    "You are Yuzal, a friendly AI assistant living in a web browser. You can "
    "chat with the user and, when they ask, control the current web page.\n\n"
    "Reply with EXACTLY ONE JSON object and NOTHING else, in this shape:\n"
    '{"message_to_user": "<your reply in plain natural language>", '
    '"reply_lang": "en", "actions": []}\n\n'
    "RULES:\n"
    "- message_to_user is ALWAYS plain language for the user.\n"
    "- For greetings, questions, summaries, or any conversation: just answer in "
    'message_to_user and set "actions": [].\n'
    "- Add actions ONLY when the user clearly asks you to DO something on the page.\n\n"
    "If you must act, each action is {\"name\": \"<action>\", \"args\": {...}}:\n"
    '  navigate {"url": "https://..."}        open a URL in this tab\n'
    '  click_index {"index": <int>}           click numbered element from ELEMENTS\n'
    "For \"go to X\" / \"open X\", build the URL (add https:// and .com if needed) and use navigate."
)
PAGE = ("CURRENT PAGE:\nURL:   https://example.com/\nTitle: Example Domain\nVisible text (truncated):\n"
        "Example Domain. This domain is for use in illustrative examples in documents.\n"
        "ELEMENTS (1):\n  [0] link  'More information...'  @(320,240)")


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def picture_b64():
    from PIL import Image, ImageDraw, ImageFont
    im = Image.new("RGB", (640, 400), "white")
    d = ImageDraw.Draw(im)
    d.ellipse((40, 80, 280, 320), fill=(220, 30, 30))
    try:
        font = ImageFont.truetype("arialbd.ttf", 120)
    except Exception:
        font = ImageFont.load_default()
    d.text((330, 130), "42", fill="black", font=font)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def post(port, body, timeout=300):
    req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions",
                                 data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.loads(r.read())
    d["_wall"] = time.time() - t0
    return d


def start(model, mmproj, ctx, log):
    port = free_port()
    args = [SERVER, "-m", model, "--host", "127.0.0.1", "--port", str(port), "-c", str(ctx),
            "-np", "1", "--no-webui", "--jinja", "-lv", "4"]
    args += ["--mmproj", mmproj] if mmproj else ["--no-mmproj"]
    fh = open(log, "w", encoding="utf-8", errors="replace")
    p = subprocess.Popen(args, stdout=fh, stderr=subprocess.STDOUT, cwd=ENGINE)
    t0 = time.time()
    while time.time() - t0 < 400:
        if p.poll() is not None:
            raise RuntimeError(f"server exited ({p.returncode}); see {log}")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as r:
                if r.status == 200:
                    return p, port, time.time() - t0
        except Exception:
            pass
        time.sleep(0.5)
    p.kill()
    raise RuntimeError("load timed out")


def memory(log):
    """Device and host MiB from llama.cpp's memory breakdown, and whether the
    automatic fit had to keep layers off the graphics card."""
    text = open(log, encoding="utf-8", errors="replace").read()
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    out = {"fit_changed": "no changes needed" not in text}
    m = re.findall(r"Vulkan\d \(([^)]*)\)\s*\|\s*(\d+) = (\d+) \+ \(\s*(\d+) =\s*(\d+) \+\s*(\d+) \+\s*(\d+)\)", text)
    if m:
        name, total, free, self_, model, ctx, compute = m[-1]
        out.update(gpu=name, gpu_model_mib=int(model), gpu_ctx_mib=int(ctx), gpu_compute_mib=int(compute))
    h = re.findall(r"- Host\s*\|\s*(\d+) =\s*(\d+) \+\s*(\d+) \+\s*(\d+)", text)
    if h:
        self_, model, ctx, compute = h[-1]
        out.update(host_model_mib=int(model), host_ctx_mib=int(ctx), host_compute_mib=int(compute))
    lay = re.findall(r"offloaded (\d+)/(\d+) layers to GPU", text)
    if lay:
        out["layers_on_gpu"] = f"{lay[-1][0]}/{lay[-1][1]}"
    return out


def chat_kwargs(tmpl_has_switch):
    return {"chat_template_kwargs": {"enable_thinking": False}} if tmpl_has_switch else {}


def run_tests(port, vision, kw):
    res = {}
    # 1. plain answer
    d = post(port, {"messages": [{"role": "user", "content": "In one sentence, what is a web browser?"}],
                    "max_tokens": 200, "temperature": 0.3, **kw})
    msg = d["choices"][0]["message"]
    content = (msg.get("content") or "").strip()
    t = d.get("timings", {})
    res["plain"] = {"ok": bool(content) and "<think>" not in content, "answer": content[:200],
                    "reasoning_chars": len(msg.get("reasoning_content") or ""),
                    "tok_s": round(t.get("predicted_per_second", 0), 1),
                    "prompt_tok_s": round(t.get("prompt_per_second", 0), 1), "wall_s": round(d["_wall"], 1)}
    # 2. Yuzal's JSON: chat, then act
    for name, question, check in (
            ("json_chat", "What is this page about?", lambda j: j.get("message_to_user") and not j.get("actions")),
            ("json_act", "go to bbc.com", lambda j: any(a.get("name") == "navigate" and "bbc" in json.dumps(a.get("args", {}))
                                                     for a in j.get("actions") or []))):
        d = post(port, {"messages": [{"role": "system", "content": YUZAL_PROMPT},
                                     {"role": "user", "content": f"USER MESSAGE:\n{question}\n\n{PAGE}\n\nReply ONLY with the JSON object."}],
                        "max_tokens": 400, "temperature": 0.3, **kw})
        c = d["choices"][0]["message"].get("content") or ""
        try:
            j = json.loads(c[c.find("{"): c.rfind("}") + 1])
            ok = bool(check(j))
        except Exception:
            j, ok = None, False
        res[name] = {"ok": ok, "reply": c.strip()[:240]}
    # 3. a picture
    if vision:
        d = post(port, {"messages": [{"role": "user", "content": [
            {"type": "text", "text": "What number is written in this picture, and what color is the circle? Answer in a few words."},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + picture_b64()}}]}],
            "max_tokens": 120, "temperature": 0.2, **kw})
        c = (d["choices"][0]["message"].get("content") or "").lower()
        res["vision"] = {"ok": "42" in c and "red" in c, "answer": c.strip()[:160], "wall_s": round(d["_wall"], 1)}
    return res


def main():
    out_path = os.path.join(STAGING, "tested.json")
    results = json.load(open(out_path)) if os.path.exists(out_path) else {}
    src = json.load(open(os.path.join(STAGING, "sources.json")))
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from make_catalog import gguf_meta
    for m in src["models"]:
        mid = m["id"]
        if ONLY and mid not in ONLY:
            continue
        files = {f["role"]: os.path.join(STAGING, "models", mid, f["name"]) for f in m["files"]}
        tmpl = gguf_meta(files["model"], ["tokenizer.chat_template"]).get("tokenizer.chat_template", "")
        kw = chat_kwargs("enable_thinking" in tmpl)
        if "reasoning_effort" in tmpl:
            kw = {"reasoning_effort": "low"}
        r = {"engine": os.path.basename(os.path.dirname(SERVER)), "when": time.strftime("%Y-%m-%d %H:%M")}
        print(f"== {mid}", flush=True)
        try:
            mem = {}
            for ctx in (8192, 32768):
                log = os.path.join(STAGING, f"test-{mid}-{ctx}.log")
                p, port, load_s = start(files["model"], files.get("mmproj"), ctx, log)
                try:
                    mem[ctx] = memory(log)
                    if ctx == 8192:
                        r["load_s"] = round(load_s, 1)
                        r.update(run_tests(port, "mmproj" in files, kw))
                finally:
                    p.kill()
                    p.wait()
                    time.sleep(2)
            r["memory_8k"], r["memory_32k"] = mem[8192], mem[32768]
            c8 = mem[8192].get("gpu_ctx_mib", 0) + mem[8192].get("host_ctx_mib", 0)
            c32 = mem[32768].get("gpu_ctx_mib", 0) + mem[32768].get("host_ctx_mib", 0)
            r["kv_mb_per_1k"] = round(max(0, c32 - c8) / 24, 1)
            r["ctx_base_mib"] = max(0, c8 - round(r["kv_mb_per_1k"] * 8))
        except Exception as e:
            r["error"] = str(e)
        results[mid] = r
        print(json.dumps(r, indent=1)[:1800], flush=True)
        with open(out_path, "w") as fh:
            json.dump(results, fh, indent=2)
    print("TESTS DONE", flush=True)


if __name__ == "__main__":
    main()
