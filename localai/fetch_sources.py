"""Download the pinned engine and model files into the staging folder, with
resume, and check each one against its published SHA-256.

    C:/Python314/python.exe -I fetch_sources.py C:/tizcat-models-staging

Writes sources.json (every file: where it came from, size, sha256) next to
the downloads. Safe to re-run: finished files are skipped after a hash check.
"""
import hashlib
import json
import os
import sys
import time
import urllib.request

OUT = sys.argv[1]
HF = "https://huggingface.co"

MODELS = [
    # id, repo, revision, [(role, file)]
    ("qwen3.5-0.8b", "ggml-org/Qwen3.5-0.8B-GGUF", "1c0b5292de5ccd62235595d1557c0d70d46c3d9d",
     [("model", "Qwen3.5-0.8B-Q8_0.gguf"), ("mmproj", "mmproj-Qwen3.5-0.8B-Q8_0.gguf")]),
    ("qwen3.5-2b", "unsloth/Qwen3.5-2B-GGUF", "f6d5376be1edb4d416d56da11e5397a961aca8ae",
     [("model", "Qwen3.5-2B-Q4_K_M.gguf"), ("mmproj", "mmproj-F16.gguf")]),
    ("qwen3.5-4b", "ggml-org/Qwen3.5-4B-GGUF", "8d43d974efc48399cb58957ad49c8b26bf5a109c",
     [("model", "Qwen3.5-4B-Q4_K_M.gguf"), ("mmproj", "mmproj-Qwen3.5-4B-Q8_0.gguf")]),
    ("qwen3.5-9b", "unsloth/Qwen3.5-9B-GGUF", "3885219b6810b007914f3a7950a8d1b469d598a5",
     [("model", "Qwen3.5-9B-Q4_K_M.gguf"), ("mmproj", "mmproj-F16.gguf")]),
    ("gemma-4-e4b", "google/gemma-4-E4B-it-qat-q4_0-gguf", "4b4a2c1d584be7264f87aac328a1bc739ce81b6c",
     [("model", "gemma-4-E4B_q4_0-it.gguf"), ("mmproj", "gemma-4-E4B-it-mmproj.gguf")]),
    ("gemma-4-12b", "google/gemma-4-12B-it-qat-q4_0-gguf", "29d097773436b69ff9feafd636ab4cf873786537",
     [("model", "gemma-4-12b-it-qat-q4_0.gguf"), ("mmproj", "mmproj-gemma-4-12b-it-qat-q4_0.gguf")]),
    ("gemma-4-26b-a4b", "google/gemma-4-26B-A4B-it-qat-q4_0-gguf", "d1c082be9cf3c8a514acf63b8761f4b41935842e",
     [("model", "gemma-4-26B_q4_0-it.gguf"), ("mmproj", "gemma-4-26B-it-mmproj.gguf")]),
    ("gpt-oss-20b", "ggml-org/gpt-oss-20b-GGUF", "41e8a94d15d62070b36cf4553a0250717ecf46b8",
     [("model", "gpt-oss-20b-MXFP4.gguf")]),
]

ENGINE_TAG = "b13099"
ENGINES = [("llama-vulkan", f"llama-{ENGINE_TAG}-bin-win-vulkan-x64.zip"),
           ("llama-cpu", f"llama-{ENGINE_TAG}-bin-win-cpu-x64.zip")]


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "tizcat-models-fetch"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(8 << 20)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def download(url, dest, size):
    part = dest + ".part"
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if have > size:
        os.remove(part)
        have = 0
    tries = 0
    while have < size:
        req = urllib.request.Request(url, headers={"User-Agent": "tizcat-models-fetch",
                                                   "Range": f"bytes={have}-"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r, open(part, "ab") as f:
                if have and r.status != 206:
                    raise RuntimeError(f"server ignored the range request ({r.status})")
                last = time.time()
                while True:
                    b = r.read(4 << 20)
                    if not b:
                        break
                    f.write(b)
                    have += len(b)
                    if time.time() - last > 30:
                        print(f"   {os.path.basename(dest)}: {have / 1e9:.2f} / {size / 1e9:.2f} GB", flush=True)
                        last = time.time()
        except Exception as e:
            tries += 1
            print(f"   retry {tries} after: {e}", flush=True)
            if tries > 30:
                raise
            time.sleep(min(60, 5 * tries))
            have = os.path.getsize(part)
    os.replace(part, dest)


def fetch(url, dest, size, sha):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.exists(dest) and os.path.getsize(dest) == size and sha256_of(dest) == sha:
        print(f"ok (already here) {dest}", flush=True)
        return
    print(f"downloading {url} ({size / 1e9:.2f} GB)", flush=True)
    download(url, dest, size)
    got = sha256_of(dest)
    if got != sha:
        os.replace(dest, dest + ".bad")
        raise RuntimeError(f"SHA-256 mismatch for {dest}: {got} != {sha}")
    print(f"ok {dest}", flush=True)


def main():
    os.makedirs(OUT, exist_ok=True)
    record = {"engine": {"tag": ENGINE_TAG, "files": []}, "models": []}

    rel = get_json(f"https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/{ENGINE_TAG}")
    assets = {a["name"]: a for a in rel["assets"]}
    for eid, name in ENGINES:
        a = assets[name]
        sha = (a.get("digest") or "").split(":", 1)[1]
        dest = os.path.join(OUT, "engine", name)
        fetch(a["browser_download_url"], dest, a["size"], sha)
        record["engine"]["files"].append({"id": eid, "name": name, "size": a["size"], "sha256": sha,
                                          "source": a["browser_download_url"]})

    # Small files first, so the quick tests can start while the big ones come.
    order = sorted(MODELS, key=lambda m: m[0] != "qwen3.5-0.8b")
    for mid, repo, rev, files in order:
        tree = get_json(f"{HF}/api/models/{repo}/tree/{rev}?recursive=1")
        info = {f["path"]: f for f in tree if f.get("type") == "file"}
        entry = {"id": mid, "repo": repo, "revision": rev, "files": []}
        for role, fname in files:
            f = info[fname]
            sha = f["lfs"]["oid"]
            size = f["size"]
            url = f"{HF}/{repo}/resolve/{rev}/{fname}"
            dest = os.path.join(OUT, "models", mid, fname)
            fetch(url, dest, size, sha)
            entry["files"].append({"role": role, "name": fname, "size": size, "sha256": sha,
                                   "source": f"{HF}/{repo}/blob/{rev}/{fname}"})
        record["models"].append(entry)
        with open(os.path.join(OUT, "sources.json"), "w", encoding="utf-8") as fh:
            json.dump(record, fh, indent=2)
    with open(os.path.join(OUT, "sources.json"), "w", encoding="utf-8") as fh:
        json.dump(record, fh, indent=2)
    print("ALL DONE", flush=True)


if __name__ == "__main__":
    main()
