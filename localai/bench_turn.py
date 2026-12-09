"""Time one realistic Yuzal turn (a page of about 2,000 tokens in, a short
reply out) for some models, on the graphics-card engine and on the
processor-only engine.

    python bench_turn.py <staging> <engine root> <model ids...>

<engine root> holds the vulkan and cpu folders (llama.cpp builds). Writes
<staging>/bench.json: per model and engine, reading and writing speed in
tokens a second and the seconds the turn took.
"""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request

STAGING, ENGINES = sys.argv[1], sys.argv[2]
IDS = [a for a in sys.argv[3:] if not a.startswith("--")]
# --gpu-only skips the processor-only runs (a big model on the processor
# alone needs as much free memory as the model is large).
KINDS = ("vulkan",) if "--gpu-only" in sys.argv else ("vulkan", "cpu")

# The system prompt exactly as Yuzal sends it.
_lib = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "yuzal", "lib", "localai.js").replace("\\", "/")
SYSTEM = subprocess.run(["node", "--input-type=module", "-e",
                         f"import('file:///{_lib}').then(m => process.stdout.write(m.SYSTEM_PROMPT))"],
                        capture_output=True, text=True, encoding="utf-8", check=True).stdout

PAGE = ("URL:   https://www.example-news.com/world/today\nTitle: World news today\nVisible text (truncated):\n" +
        ("Leaders met on Tuesday to discuss trade, climate and security. Markets rose slightly after the "
         "announcement, while analysts warned that details remain unclear. ") * 22 +
        "\nELEMENTS (90): click/fill these by index:\n" +
        "\n".join(f"  [{i}] link  \"Story number {i} about events\"  @({20 + i % 5 * 200},{100 + i * 18})" for i in range(90)))


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def run(kind, model, mmproj):
    exe = os.path.join(ENGINES, kind, "llama-server.exe")
    port = free_port()
    args = [exe, "-m", model, "--host", "127.0.0.1", "--port", str(port), "-c", "8192", "-np", "1",
            "--no-webui", "--jinja", "--no-mmproj"]
    if kind == "cpu":
        args += ["-ngl", "0", "-t", "16"]
    log = open(os.path.join(STAGING, f"bench-{os.path.basename(model)}-{kind}.log"), "w")
    p = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT, cwd=os.path.dirname(exe))
    try:
        t0 = time.time()
        while time.time() - t0 < 600:
            if p.poll() is not None:
                return {"error": "exited"}
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.5)
        out = {}
        for n in (1, 2):      # the second turn shows the steady state
            body = {"messages": [{"role": "system", "content": SYSTEM},
                                 {"role": "user", "content": f"USER MESSAGE:\nWhat are the main stories on this page? (turn {n})\n\n"
                                                             f"{'=' * 40}\nCURRENT PAGE:\n{PAGE}\n\nReply ONLY with the JSON object."}],
                    "max_tokens": 160, "temperature": 0.3, "cache_prompt": False}
            name = os.path.basename(model).lower()
            if "gpt-oss" in name:
                body["reasoning_effort"] = "low"
            else:
                body["chat_template_kwargs"] = {"enable_thinking": False}
            t1 = time.time()
            req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions", data=json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=900) as r:
                d = json.loads(r.read())
            t = d.get("timings", {})
            out[f"turn{n}"] = {"prompt_tokens": t.get("prompt_n"), "prefill_tok_s": round(t.get("prompt_per_second", 0), 1),
                               "tok_s": round(t.get("predicted_per_second", 0), 1), "reply_tokens": t.get("predicted_n"),
                               "seconds": round(time.time() - t1, 1)}
        return out
    finally:
        p.kill(); p.wait(); log.close(); time.sleep(2)


def main():
    path = os.path.join(STAGING, "bench.json")
    res = json.load(open(path)) if os.path.exists(path) else {}
    src = json.load(open(os.path.join(STAGING, "sources.json")))
    for m in src["models"]:
        if m["id"] not in IDS:
            continue
        files = {f["role"]: os.path.join(STAGING, "models", m["id"], f["name"]) for f in m["files"]}
        for kind in KINDS:
            print(f"== {m['id']} {kind}", flush=True)
            r = run(kind, files["model"], files.get("mmproj"))
            res.setdefault(m["id"], {})[kind] = r
            print(json.dumps(r), flush=True)
            json.dump(res, open(path, "w"), indent=2)
    print("BENCH DONE", flush=True)


if __name__ == "__main__":
    main()
