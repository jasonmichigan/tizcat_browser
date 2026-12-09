# Builds the TizCat package for another computer:
#   TizCat-<version>-<date>.zip = the installed TizCat (today's build, with
#   Yuzal and the modules) + Start-TizCat.ps1 + yuzal-helper\ (Yuzal's Python
#   helper: code only, no keys, chat history, memory or logs).
# Then copies the zip, the installer, the check and the Gemini key scripts to
# G:\My Drive\ai\tizcat. Run it after scripts\install.ps1 has installed a new
# TizCat; make_doc.py rewrites G:\My Drive\ai\tizcat_transfer.docx when the
# instructions change.
#   python scripts\transfer\make_package.py                 (zip and scripts)
#   python scripts\transfer\make_package.py --scripts-only  (scripts only)
import os
import shutil
import sys
import zipfile

LOCAL = os.environ["LOCALAPPDATA"]
APP = os.path.join(LOCAL, "TizCat", "Application")
current = open(os.path.join(APP, "current.txt"), encoding="utf-8").read().strip()
SRC_APP = os.path.join(APP, current)
AI = r"C:\University\Business\my_ai\ai_browser"
HERE = os.path.dirname(os.path.abspath(__file__))
DEST = r"G:\My Drive\ai\tizcat"
version, stamp = current.split("-", 1)
zip_name = f"TizCat-{version}-{stamp[:8]}.zip"
out_zip = os.path.join(os.environ["TEMP"], zip_name)  # never inside the repository

helper = [("web_dashboard.py", os.path.join(AI, "web_dashboard.py")),
          ("requirements.txt", os.path.join(AI, "requirements.txt")),
          ("files/mic_test.html", os.path.join(AI, "files", "mic_test.html"))]
for name in sorted(os.listdir(os.path.join(AI, "files"))):
    if name.startswith("webd_") and name.endswith(".py"):
        helper.append(("files/" + name, os.path.join(AI, "files", name)))

os.makedirs(DEST, exist_ok=True)
if "--scripts-only" not in sys.argv:
    count = 0
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for root, dirs, files in os.walk(SRC_APP):
            for f in files:
                full = os.path.join(root, f)
                z.write(full, os.path.relpath(full, SRC_APP).replace("\\", "/"))
                count += 1
        z.write(os.path.join(HERE, "Start-TizCat.ps1"), "Start-TizCat.ps1")
        for arc, full in helper:
            z.write(full, "yuzal-helper/" + arc)
        # Yuzal's Local AI helper, built on the other PC by Start-TizCat.ps1
        # with the C# compiler Windows has.
        for name in ("TizCatLocalAI.cs", "build.ps1"):
            z.write(os.path.join(HERE, "..", "..", "localai", name), "localai/" + name)
        count += 3 + len(helper)
    print(f"{zip_name}: {count} files, {os.path.getsize(out_zip) / 1e6:.0f} MB "
          f"(TizCat {current}; helper {len(helper)} files)")
    shutil.copy2(out_zip, os.path.join(DEST, zip_name))

for name in ("Install-TizCat.ps1", "Check-TizCat.ps1", "Set-GeminiKey.ps1"):
    shutil.copy2(os.path.join(HERE, name), os.path.join(DEST, name))
# A .cmd file keeps Windows line ends.
for name in ("Install TizCat.cmd", "Check TizCat.cmd", "Set Gemini key.cmd"):
    cmd = open(os.path.join(HERE, name), encoding="utf-8").read().replace("\r\n", "\n")
    open(os.path.join(DEST, name), "w", encoding="ascii", newline="\r\n").write(cmd)
print("copied to", DEST, sorted(os.listdir(DEST)))
