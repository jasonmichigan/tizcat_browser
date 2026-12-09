"""Create tizcat-models' GitHub releases and upload their files.

    python upload_releases.py <staging> [--only tag1,tag2]

Reads <staging>/releases.json (written by make_catalog.py). For each
release: creates it if missing, then uploads every file GitHub does not
have yet with the same size. Safe to run again after an interruption.

The GitHub sign-in is the one git already keeps for github.com on this PC
(git credential fill); it is passed in a header and never printed.
"""
import http.client
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

OWNER, REPO = "jasonmichigan", "tizcat-models"
STAGING = sys.argv[1]
ONLY = set()
if "--only" in sys.argv:
    ONLY = set(sys.argv[sys.argv.index("--only") + 1].split(","))


def token():
    out = subprocess.run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\nusername=jasonmichigan\n\n",
                         capture_output=True, text=True, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    for line in out.stdout.splitlines():
        if line.startswith("password="):
            return line[len("password="):]
    sys.exit("No GitHub sign-in found in git's credential store.")


TOKEN = token()
HEADERS = {"Authorization": f"token {TOKEN}", "Accept": "application/vnd.github+json",
           "User-Agent": "tizcat-models-upload", "X-GitHub-Api-Version": "2022-11-28"}


def api(method, path, body=None):
    req = urllib.request.Request(f"https://api.github.com{path}", method=method, headers=HEADERS,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


def release_for(rel):
    st, d = api("GET", f"/repos/{OWNER}/{REPO}/releases/tags/{rel['tag']}")
    if st == 200:
        return d
    st, d = api("POST", f"/repos/{OWNER}/{REPO}/releases",
                {"tag_name": rel["tag"], "target_commitish": "main", "name": rel["title"], "body": rel["notes"],
                 "draft": False, "prerelease": False, "make_latest": "false"})
    if st != 201:
        sys.exit(f"could not create release {rel['tag']}: {st} {d.get('message') if d else ''}")
    return d


def assets(rid):
    out, page = {}, 1
    while True:
        st, d = api("GET", f"/repos/{OWNER}/{REPO}/releases/{rid}/assets?per_page=100&page={page}")
        if st != 200 or not d:
            return out
        for a in d:
            out[a["name"]] = a
        page += 1


def upload(rid, path, name):
    size = os.path.getsize(path)
    q = urllib.parse.urlencode({"name": name})
    for attempt in range(1, 6):
        conn = http.client.HTTPSConnection("uploads.github.com", timeout=600)
        try:
            conn.putrequest("POST", f"/repos/{OWNER}/{REPO}/releases/{rid}/assets?{q}")
            for k, v in HEADERS.items():
                conn.putheader(k, v)
            conn.putheader("Content-Type", "application/octet-stream")
            conn.putheader("Content-Length", str(size))
            conn.endheaders()
            t0, sent, last = time.time(), 0, time.time()
            with open(path, "rb") as f:
                while True:
                    b = f.read(4 << 20)
                    if not b:
                        break
                    conn.send(b)
                    sent += len(b)
                    if time.time() - last > 30:
                        print(f"   {name}: {sent / 1e9:.2f} / {size / 1e9:.2f} GB, {sent / (time.time() - t0) / 1e6:.0f} MB/s", flush=True)
                        last = time.time()
            r = conn.getresponse()
            body = r.read()
            if r.status == 201:
                print(f"   uploaded {name} ({size / 1e9:.2f} GB) in {time.time() - t0:.0f} s", flush=True)
                return
            msg = (json.loads(body or b"{}") or {}).get("message", "")
            print(f"   {name}: GitHub answered {r.status} {msg}; retrying", flush=True)
            # A half-made asset blocks the name: remove it before retrying.
            for a in assets(rid).values():
                if a["name"] == name:
                    api("DELETE", f"/repos/{OWNER}/{REPO}/releases/assets/{a['id']}")
        except Exception as e:
            print(f"   {name}: {e}; retrying", flush=True)
        finally:
            conn.close()
        time.sleep(10 * attempt)
    sys.exit(f"giving up on {name}")


def main():
    rels = json.load(open(os.path.join(STAGING, "releases.json")))
    for rel in rels:
        if ONLY and rel["tag"] not in ONLY:
            continue
        print(f"== {rel['tag']}", flush=True)
        r = release_for(rel)
        have = assets(r["id"])
        for path, name in rel["files"]:
            a = have.get(name)
            if a and a.get("state") == "uploaded" and a.get("size") == os.path.getsize(path):
                print(f"   already there: {name}", flush=True)
                continue
            if a:
                api("DELETE", f"/repos/{OWNER}/{REPO}/releases/assets/{a['id']}")
            upload(r["id"], path, name)
    print("UPLOAD DONE", flush=True)


if __name__ == "__main__":
    main()
