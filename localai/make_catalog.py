"""Make TizCat's local AI catalog and the release files it points to.

TizCat offers only the engine build and model versions listed in
catalog.json, in github.com/jasonmichigan/tizcat-models. This script turns
the downloads that fetch_sources.py checked (sources.json in the staging
folder) into:

  - <staging>/upload/<tag>/...  the files to attach to each GitHub release,
    big ones split into parts under 2 GB (GitHub's limit per release file);
  - <out>/catalog.json          what TizCat reads: every file and part with
    its size, SHA-256 and download address, plus what each model needs.

    python make_catalog.py <staging> <out dir> [--base URL] [--part-mb N]

--base is where the release files will be downloaded from; {tag} in it is
replaced by each release's tag. The default is the GitHub releases of
tizcat-models. Tests pass a file:/// address and a small --part-mb.

The whole-file SHA-256 of every model is the one Hugging Face publishes for
the original, so anyone can check that TizCat's copy is the maker's file.
"""
import argparse
import hashlib
import json
import os
import struct
import sys
from datetime import date

REPO = "jasonmichigan/tizcat-models"
DEFAULT_BASE = f"https://github.com/{REPO}/releases/download/{{tag}}/"
GIB = 1024 ** 3

# What a person needs to know to choose, and what TizCat needs to run it.
# quality: TizCat's own 1-10 ranking for Yuzal's work (reading pages,
# answering, simple actions), used to rank what fits. kv_mb_per_1k and
# tok_s were measured on the test PC (see localai/MODELS_TESTED.md).
MODELS = {
    "qwen3.5-0.8b": dict(
        name="Qwen3.5 0.8B", family="Qwen", maker="Alibaba Cloud (Qwen team)", version="1",
        params_b=0.8, active_b=0.8, quality=2, vision=True, thinking=True,
        summary="The smallest. Quick, simple answers on almost any PC, but it often gets harder questions wrong.",
        good_for=["very old or small PCs", "short, simple questions"]),
    "qwen3.5-2b": dict(
        name="Qwen3.5 2B", family="Qwen", maker="Alibaba Cloud (Qwen team)", version="1",
        params_b=2, active_b=2, quality=3.5, vision=True, thinking=True,
        summary="Small and quick. Fine for short summaries and simple questions on PCs with 8 GB of memory.",
        good_for=["8 GB PCs", "summaries", "simple questions"]),
    "qwen3.5-4b": dict(
        name="Qwen3.5 4B", family="Qwen", maker="Alibaba Cloud (Qwen team)", version="1",
        params_b=4, active_b=4, quality=5.5, vision=True, thinking=True,
        summary="A good everyday helper for most laptops: summaries, explanations, forms and pictures.",
        good_for=["most laptops", "everyday questions", "reading pages and pictures"]),
    "qwen3.5-9b": dict(
        name="Qwen3.5 9B", family="Qwen", maker="Alibaba Cloud (Qwen team)", version="1",
        params_b=9, active_b=9, quality=7, vision=True, thinking=True,
        summary="Clearly better answers than the small ones, and fast on a graphics card with 8 GB.",
        good_for=["PCs with an 8 GB graphics card", "longer answers", "step-by-step tasks"]),
    "gemma-4-e4b": dict(
        name="Gemma 4 E4B", family="Gemma", maker="Google", version="1",
        params_b=8, active_b=4, quality=5.5, vision=True, thinking=True,
        summary="Google's model for laptops. Good with many languages, and sees pictures.",
        good_for=["laptops with 16 GB", "languages other than English", "pictures"]),
    "gemma-4-12b": dict(
        name="Gemma 4 12B", family="Gemma", maker="Google", version="1",
        params_b=12, active_b=12, quality=7.5, vision=True, thinking=True,
        summary="Google's mid-size model: strong writing and reasoning. Best with a 12 GB graphics card.",
        good_for=["PCs with a 12 GB graphics card", "writing", "reasoning"]),
    "gemma-4-26b-a4b": dict(
        name="Gemma 4 26B", family="Gemma", maker="Google", version="1",
        params_b=26, active_b=4, quality=8.5, vision=True, thinking=True,
        summary="Google's strongest model for a PC. Only about 4B of its 26B parameters work on each word, so it is quicker than its size suggests. Needs 24 GB of memory or more.",
        good_for=["PCs with 32 GB of memory or a 16 GB graphics card", "hard questions", "pictures"]),
    "gpt-oss-20b": dict(
        name="gpt-oss 20B", family="gpt-oss", maker="OpenAI", version="1",
        params_b=21, active_b=3.6, quality=8, vision=False, thinking=True,
        summary="OpenAI's open model. Strong at reasoning, math and step-by-step tasks; it does not see pictures.",
        good_for=["PCs with 16 GB of memory or more", "reasoning", "math"]),
}

LICENSES = {"model": "Apache-2.0", "engine": "MIT"}

# The part of each model that llama.cpp keeps in the PC's memory even when
# the rest fits on a graphics card (mainly the table of word pieces). Read
# from the test PC's memory breakdown when the model fitted on its card;
# for the three that did not, worked out from the size of that table.
HOST_ONLY_GB = {"gemma-4-12b": 0.6, "gemma-4-26b-a4b": 0.5, "gpt-oss-20b": 0.6}


def speeds(bench, mid):
    """bench_turn.py's timings of one Yuzal turn (a page of about 3,700 tokens
    in, a short reply out) on the test PC: reading and writing speed in tokens
    a second, on the graphics card ("vulkan") and on the processor alone."""
    out = {}
    for kind, r in (bench.get(mid) or {}).items():
        t = (r or {}).get("turn2") or (r or {}).get("turn1")
        if t and t.get("tok_s"):
            out[kind] = {"read_tok_s": t["prefill_tok_s"], "write_tok_s": t["tok_s"], "turn_seconds": t["seconds"],
                         "page_tokens": t["prompt_tokens"]}
    return out


def measured(tested, mid, bench=None):
    """The numbers test_models.py measured for one model, for the catalog."""
    t = tested.get(mid) or {}
    if not t or t.get("error"):
        return {}
    m8 = t.get("memory_8k") or {}
    host_only = HOST_ONLY_GB.get(mid)
    if host_only is None and not m8.get("fit_changed"):
        host_only = round(m8.get("host_model_mib", 0) / 1024, 2)
    checks = {k: bool((t.get(k) or {}).get("ok")) for k in ("plain", "json_chat", "json_act", "vision") if k in t}
    return {
        "kv_mb_per_1k": t.get("kv_mb_per_1k"),
        "ctx_base_mib": t.get("ctx_base_mib"),
        "host_only_gb": host_only,
        "tested": {
            "on": "Windows 11 laptop, Intel Core i7-14700HX, 32 GB, NVIDIA RTX 2000 Ada 8 GB",
            "engine": "llama.cpp b13099 Vulkan",
            "when": t.get("when"),
            "checks": checks,
            "writes_tok_s": (t.get("plain") or {}).get("tok_s"),
            "layers_on_gpu": m8.get("layers_on_gpu"),
            "fits_on_8gb_card": not m8.get("fit_changed"),
            "speed": speeds(bench or {}, mid),
        },
    }


# ---------------------------------------------------------------- GGUF
def gguf_meta(path, keys):
    """A few metadata values from a GGUF file's header (no dependencies)."""
    want = set(keys)
    out = {}
    with open(path, "rb") as f:
        if f.read(4) != b"GGUF":
            raise ValueError(f"{path} is not a GGUF file")
        version, = struct.unpack("<I", f.read(4))
        n_tensors, n_kv = struct.unpack("<QQ", f.read(16))

        def rstr():
            n, = struct.unpack("<Q", f.read(8))
            return f.read(n).decode("utf-8", "replace")

        scal = {0: "<B", 1: "<b", 2: "<H", 3: "<h", 4: "<I", 5: "<i", 6: "<f", 7: "<?",
                10: "<Q", 11: "<q", 12: "<d"}

        def rval(t):
            if t in scal:
                fmt = scal[t]
                return struct.unpack(fmt, f.read(struct.calcsize(fmt)))[0]
            if t == 8:
                return rstr()
            if t == 9:
                et, = struct.unpack("<I", f.read(4))
                n, = struct.unpack("<Q", f.read(8))
                if et in scal:
                    size = struct.calcsize(scal[et])
                    f.seek(n * size, 1)          # arrays are not needed: skip
                    return f"[{n} values]"
                return [rval(et) for _ in range(n)] if n < 64 else (
                    [rval(et) for _ in range(n)] and f"[{n} values]")
            raise ValueError(f"unknown GGUF type {t}")

        for _ in range(n_kv):
            k = rstr()
            t, = struct.unpack("<I", f.read(4))
            v = rval(t)
            if k in want:
                out[k] = v
    return out


def sha256_of(path, start=0, length=None):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        f.seek(start)
        left = length
        while True:
            n = 8 << 20 if left is None else min(8 << 20, left)
            if n == 0:
                break
            b = f.read(n)
            if not b:
                break
            h.update(b)
            if left is not None:
                left -= len(b)
    return h.hexdigest()


def split(src, dest_dir, part_bytes, sha_cache):
    """Cut src into parts of at most part_bytes; returns [(path, size, sha)].
    Parts already written with the right size are not written again."""
    os.makedirs(dest_dir, exist_ok=True)
    size = os.path.getsize(src)
    name = os.path.basename(src)
    parts = []
    i = 0
    with open(src, "rb") as f:
        off = 0
        while off < size:
            i += 1
            n = min(part_bytes, size - off)
            p = os.path.join(dest_dir, f"{name}.part{i:02d}")
            if not (os.path.exists(p) and os.path.getsize(p) == n):
                f.seek(off)
                with open(p, "wb") as out:
                    left = n
                    while left:
                        b = f.read(min(8 << 20, left))
                        out.write(b)
                        left -= len(b)
            key = f"{p}|{n}|{os.path.getmtime(p)}"
            sha = sha_cache.get(key) or sha256_of(p)
            sha_cache[key] = sha
            parts.append((p, n, sha))
            off += n
    return parts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("staging")
    ap.add_argument("out")
    ap.add_argument("--base", default=DEFAULT_BASE)
    ap.add_argument("--part-mb", type=int, default=1900)
    ap.add_argument("--only", default="", help="comma-separated model ids (tests)")
    ap.add_argument("--upload-dir", default="", help="where the release files go (default <staging>/upload)")
    a = ap.parse_args()

    src = json.load(open(os.path.join(a.staging, "sources.json"), encoding="utf-8"))
    upload = a.upload_dir or os.path.join(a.staging, "upload")
    part_bytes = a.part_mb * 1024 * 1024
    if part_bytes >= 2 * GIB:
        sys.exit("parts must be under 2 GiB")
    cache_path = os.path.join(a.staging, "sha-cache.json")
    sha_cache = json.load(open(cache_path)) if os.path.exists(cache_path) else {}
    only = set(x for x in a.only.split(",") if x)
    tpath = os.path.join(a.staging, "tested.json")
    tested = json.load(open(tpath)) if os.path.exists(tpath) else {}
    bpath = os.path.join(a.staging, "bench.json")
    bench = json.load(open(bpath)) if os.path.exists(bpath) else {}
    releases = []      # what to upload: {tag, title, files: [(local path, asset name)]}

    def file_entry(path, tag, name, size, sha, role=None):
        base = a.base.replace("{tag}", tag)
        e = {"name": name, "size": size, "sha256": sha}
        if role:
            e = {"role": role, **e}
        if size > part_bytes:
            parts = split(path, os.path.join(upload, tag), part_bytes, sha_cache)
            e["parts"] = [{"url": base + os.path.basename(p), "size": n, "sha256": s} for p, n, s in parts]
            files = [(p, os.path.basename(p)) for p, _, _ in parts]
        else:
            e["url"] = base + name
            files = [(path, name)]
        return e, files

    # The engine: one release per llama.cpp build.
    etag = f"engine-{src['engine']['tag']}"
    engines, efiles = [], []
    for f in src["engine"]["files"]:
        kind = "vulkan" if "vulkan" in f["name"] else "cpu"
        path = os.path.join(a.staging, "engine", f["name"])
        e, files = file_entry(path, etag, f["name"], f["size"], f["sha256"])
        e.update({"id": f"llama-{kind}", "kind": kind, "build": src["engine"]["tag"],
                  "license": LICENSES["engine"], "source": f["source"]})
        engines.append(e)
        efiles += files
    releases.append({"tag": etag, "title": f"Engine: llama.cpp {src['engine']['tag']}",
                     "notes": (f"llama.cpp build {src['engine']['tag']} for Windows x64 (Vulkan for any graphics "
                               "card, and processor only), unchanged from github.com/ggml-org/llama.cpp. MIT license."),
                     "files": efiles})

    models = []
    for m in src["models"]:
        if only and m["id"] not in only:
            continue
        meta = dict(MODELS[m["id"]])
        tag = f"{m['id']}-v{meta['version']}"
        entry = {"id": m["id"], **{k: meta[k] for k in ("name", "family", "maker", "version")}}
        files, rfiles = [], []
        model_path = None
        for f in m["files"]:
            path = os.path.join(a.staging, "models", m["id"], f["name"])
            if f["role"] == "model":
                model_path = path
            e, ups = file_entry(path, tag, f["name"], f["size"], f["sha256"], role=f["role"])
            e["source"] = f["source"]
            files.append(e)
            rfiles += ups
        arch = gguf_meta(model_path, ["general.architecture"]).get("general.architecture", "")
        info = gguf_meta(model_path, [f"{arch}.context_length", f"{arch}.block_count",
                                      "tokenizer.chat_template"])
        tmpl = info.get("tokenizer.chat_template") or ""
        model_bytes = sum(f["size"] for f in files if f["role"] == "model")
        mmproj_bytes = sum(f["size"] for f in files if f["role"] == "mmproj")
        entry.update({
            "tag": tag,
            "architecture": arch,
            "params_b": meta["params_b"], "active_b": meta["active_b"], "quality": meta["quality"],
            # Mixture of experts: only some of the weights work on each word.
            # (Gemma 4 E4B's "effective 4B" is different: its extra weights are
            # per-layer tables that stay in the PC's memory.)
            "moe": m["id"] in ("gemma-4-26b-a4b", "gpt-oss-20b"),
            "vision": meta["vision"] and mmproj_bytes > 0,
            "thinking": meta["thinking"],
            "thinking_switch": "enable_thinking" in tmpl,
            "reasoning_levels": "reasoning_effort" in tmpl,
            "ctx_max": int(info.get(f"{arch}.context_length") or 8192),
            "layers": int(info.get(f"{arch}.block_count") or 0),
            "model_gb": round(model_bytes / 1e9, 2),
            "mmproj_gb": round(mmproj_bytes / 1e9, 2),
            "download_gb": round((model_bytes + mmproj_bytes) / 1e9, 2),
            **measured(tested, m["id"], bench),
            "summary": meta["summary"], "good_for": meta["good_for"],
            "license": LICENSES["model"],
            "source_repo": f"https://huggingface.co/{m['repo']}",
            "source_revision": m["revision"],
            "engine_vulkan": "llama-vulkan", "engine_cpu": "llama-cpu",
            "min_engine": src["engine"]["tag"],
            "min_helper": 1,
            "files": files,
        })
        models.append(entry)
        releases.append({"tag": tag, "title": f"{meta['name']} (TizCat version {meta['version']})",
                         "notes": (f"{meta['name']} by {meta['maker']}, {meta['family']} family, Apache 2.0 license. "
                                   f"Unchanged GGUF files from https://huggingface.co/{m['repo']} at revision "
                                   f"{m['revision']}; files over 1.9 GB are split into parts that TizCat joins and "
                                   "checks against the original's SHA-256 (see catalog.json)."),
                         "files": rfiles})

    catalog = {
        "schema": 1,
        "updated": date.today().isoformat(),
        "about": ("The engine build and model versions TizCat offers for Yuzal's local AI. TizCat downloads only "
                  "what is listed here, and checks every file against its SHA-256."),
        "explainer": "https://www.tizcat.com/local-ai",
        "engines": engines,
        "models": models,
    }
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "catalog.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(catalog, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    with open(os.path.join(a.staging, "releases.json"), "w", encoding="utf-8") as fh:
        json.dump(releases, fh, indent=2)
    with open(cache_path, "w") as fh:
        json.dump(sha_cache, fh)
    print(f"catalog: {len(models)} models, {len(engines)} engines -> {a.out}")
    for r in releases:
        print(f"  {r['tag']}: {len(r['files'])} files")


if __name__ == "__main__":
    main()
