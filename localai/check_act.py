"""Ask the small models to act the way Yuzal really asks: her full prompt,
with its worked examples (test_models.py uses a shorter one).

    python check_act.py <staging> <vulkan engine dir> <model ids...>

Prints, per model, whether "go to bbc.com" and "open wikipedia" gave a
navigate action, and whether a plain question gave none.
"""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request

STAGING, ENGINE = sys.argv[1], sys.argv[2]
IDS = sys.argv[3:]
_lib = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "yuzal", "lib", "localai.js").replace("\\", "/")
SYSTEM = subprocess.run(["node", "--input-type=module", "-e",
                         f"import('file:///{_lib}').then(m => process.stdout.write(m.SYSTEM_PROMPT))"],
                        capture_output=True, text=True, encoding="utf-8", check=True).stdout
SYSTEM += ('\n\n*** Write message_to_user in English; set reply_lang to "en". For Persian use the Persian '
           'alphabet. Reply with ONLY the JSON object, no <think> text. ***')
PAGE = ("URL:   https://example.com/\nTitle: Example Domain\nVisible text (truncated):\n"
        "Example Domain. This domain is for use in illustrative examples in documents.\n"
        "ELEMENTS (1): click/fill these by index:\n  [0] link  \"More information...\"  @(320,240)")


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def ask(port, question):
    user = (f"USER MESSAGE:\n{question}\n\n{'=' * 40}\nCURRENT PAGE:\n{PAGE}\n\nReply ONLY with the JSON object.")
    body = {"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
            "max_tokens": 300, "temperature": 0.3, "chat_template_kwargs": {"enable_thinking": False}}
    req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=300) as r:
        c = json.loads(r.read())["choices"][0]["message"].get("content") or ""
    try:
        return json.loads(c[c.find("{"): c.rfind("}") + 1]), c
    except Exception:
        return None, c


src = json.load(open(os.path.join(STAGING, "sources.json")))
for m in src["models"]:
    if m["id"] not in IDS:
        continue
    model = os.path.join(STAGING, "models", m["id"], next(f["name"] for f in m["files"] if f["role"] == "model"))
    port = free_port()
    p = subprocess.Popen([os.path.join(ENGINE, "llama-server.exe"), "-m", model, "--host", "127.0.0.1", "--port", str(port),
                          "-c", "8192", "-np", "1", "--no-webui", "--jinja", "--no-mmproj"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=ENGINE)
    try:
        for _ in range(240):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as r:
                    if r.status == 200:
                        break
            except Exception:
                time.sleep(0.5)
        res = {}
        for q, want in (("go to bbc.com", "bbc"), ("open wikipedia", "wikipedia"), ("what is this page about?", None)):
            j, raw = ask(port, q)
            acts = (j or {}).get("actions") or []
            nav = any(a.get("name") in ("navigate", "new_tab") and want and want in json.dumps(a).lower() for a in acts)
            res[q] = (nav if want else (j is not None and not acts), raw.strip()[:120])
        print(m["id"], json.dumps(res), flush=True)
    finally:
        p.kill(); p.wait(); time.sleep(2)
