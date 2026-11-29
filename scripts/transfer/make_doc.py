# Writes G:\My Drive\ai\tizcat_transfer.docx: how to move TizCat to another
# Windows computer, run it from C:\Program Files\TizCat, make the desktop
# shortcut, and connect Yuzal to Claude, Gemini and the local Gemma engine.
import docx
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor, Inches

OUT = r"G:\My Drive\ai\tizcat_transfer.docx"
ZIP = "TizCat-157.0.8103.27-20261129.zip"

d = docx.Document()
sec = d.sections[0]
sec.page_width, sec.page_height = Inches(8.5), Inches(11)
for side in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
    setattr(sec, side, Inches(0.9))

st = d.styles
st["Normal"].font.name = "Calibri"
st["Normal"].font.size = Pt(11)
st["Normal"].paragraph_format.space_after = Pt(6)
for name, size, color in (("Title", 24, "1F2937"), ("Heading 1", 15, "92400E"), ("Heading 2", 12, "1F2937")):
    s = st[name]
    s.font.name = "Calibri"
    s.font.size = Pt(size)
    s.font.bold = True
    s.font.color.rgb = RGBColor.from_string(color)
    s.paragraph_format.space_before = Pt(14 if name != "Title" else 0)
    s.paragraph_format.space_after = Pt(6)
    s.paragraph_format.keep_with_next = True

d.core_properties.author = "TizCat"
d.core_properties.title = "Moving TizCat to another computer"
d.core_properties.comments = ""


def shade(cell, fill):
    tc = cell._tc.get_or_add_tcPr()
    s = OxmlElement("w:shd")
    s.set(qn("w:val"), "clear")
    s.set(qn("w:color"), "auto")
    s.set(qn("w:fill"), fill)
    tc.append(s)


def para(text="", bold_lead=None, style=None):
    p = d.add_paragraph(style=style)
    if bold_lead:
        r = p.add_run(bold_lead)
        r.bold = True
    add_rich(p, text)
    return p


def add_rich(p, text):
    # **bold** spans inside text.
    parts = text.split("**")
    for i, part in enumerate(parts):
        if part:
            r = p.add_run(part)
            r.bold = i % 2 == 1


def steps(items, start=1):
    for i, text in enumerate(items, start):
        p = d.add_paragraph()
        pf = p.paragraph_format
        pf.left_indent = Inches(0.35)
        pf.first_line_indent = Inches(-0.25)
        pf.space_after = Pt(4)
        r = p.add_run(f"{i}.  ")
        r.bold = True
        add_rich(p, text)


def bullets(items):
    for text in items:
        p = d.add_paragraph()
        pf = p.paragraph_format
        pf.left_indent = Inches(0.35)
        pf.first_line_indent = Inches(-0.2)
        pf.space_after = Pt(3)
        p.add_run("\u2022  ")
        add_rich(p, text)


def code(text):
    p = d.add_paragraph()
    pf = p.paragraph_format
    pf.left_indent = Inches(0.35)
    pf.space_before = Pt(2)
    pf.space_after = Pt(6)
    pPr = p._p.get_or_add_pPr()
    s = OxmlElement("w:shd")
    s.set(qn("w:val"), "clear")
    s.set(qn("w:color"), "auto")
    s.set(qn("w:fill"), "F3F4F6")
    pPr.append(s)
    r = p.add_run(text)
    r.font.name = "Consolas"
    r._element.rPr.rFonts.set(qn("w:eastAsia"), "Consolas")
    r.font.size = Pt(10)


def note(text):
    t = d.add_table(rows=1, cols=1)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    c = t.rows[0].cells[0]
    shade(c, "FEF3C7")
    c.paragraphs[0].paragraph_format.space_after = Pt(2)
    add_rich(c.paragraphs[0], text)
    d.add_paragraph().paragraph_format.space_after = Pt(0)


def table(header, rows, widths):
    t = d.add_table(rows=1, cols=len(header))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, h in enumerate(header):
        c = t.rows[0].cells[i]
        shade(c, "E5E7EB")
        c.paragraphs[0].add_run(h).bold = True
    for row in rows:
        cells = t.add_row().cells
        for i, v in enumerate(row):
            add_rich(cells[i].paragraphs[0], v)
    for row in t.rows:
        for i, w in enumerate(widths):
            row.cells[i].width = Inches(w)
    d.add_paragraph().paragraph_format.space_after = Pt(0)


# ---------------------------------------------------------------------------
d.add_paragraph("Moving TizCat to another computer", style="Title")
para("How to copy TizCat to a second Windows computer, run it from C:\\Program Files\\TizCat, "
     "make its desktop shortcut, and connect Yuzal to Claude, Gemini and the local Gemma engine. "
     "TizCat version 157.0.8103.27, built November 29, 2026.")
note("**Nothing here changes your accounts or servers.** It does not touch account.tizcat.com, "
     "Cloudflare, Resend or the steps in emails_1.docx (Part 10 onward stays as it is). The second "
     "computer simply becomes one more TizCat signed in to your TizCat account.")

d.add_heading("What is in the shared folder", level=1)
para("G:\\My Drive\\ai\\tizcat holds three files:")
table(["File", "What it is"], [
    [ZIP, "TizCat itself (with Yuzal, TizCat Services and JibWallet), Yuzal's helper program and "
          "the start file. About 219 MB."],
    ["Install TizCat.cmd", "Double-click it on the other computer to install TizCat."],
    ["Install-TizCat.ps1", "The installer that Install TizCat.cmd runs."],
], [2.6, 4.1])
para("Not in the folder, on purpose:")
bullets([
    "Your bookmarks, settings and saved pages: they come through **TizCat sync** when you sign in.",
    "Your **Gemini key** and your **Claude login**: you set them up on the other computer (sections F and G).",
    "Yuzal's chat history and memory, and the local AI models (downloaded on the other computer in section H).",
])

d.add_heading("Before you start", level=1)
bullets([
    "Windows 10 or 11, 64-bit.",
    "**Administrator rights** on that computer (installing into C:\\Program Files needs them). "
    "No rights? See the end of section B.",
    "Free space: about 1 GB for TizCat, plus about 8 GB for the two local AI models.",
    "Memory: 8 GB is enough for TizCat and Gemma; 16 GB is better for the larger local model.",
    "An internet connection for the first start.",
])

# ---------------------------------------------------------------------------
d.add_heading("A. Share the folder with the other computer", level=1)
d.add_heading("If the other computer uses the same Google account", level=2)
steps([
    "On the other computer, install **Google Drive for desktop** (google.com/drive/download) and sign in "
    "with the same Google account.",
    "Open File Explorer. The folder appears as **G:\\My Drive\\ai\\tizcat** (the drive letter may differ).",
    "Right-click the tizcat folder, choose **Offline access**, then **Available offline**, and wait until the "
    "zip has finished downloading (its cloud icon turns into a check mark).",
])
d.add_heading("If it uses a different Google account", level=2)
steps([
    "On this computer, open **drive.google.com**, go to **My Drive > ai**, right-click **tizcat**, choose "
    "**Share** and add the other account's email address (Viewer is enough).",
    "On the other computer, open drive.google.com with that account, go to **Shared with me**, right-click "
    "**tizcat** and choose **Download**. Google sends a zip of the folder.",
    "Right-click the downloaded zip, choose **Extract All**, and use the extracted tizcat folder in section B.",
])

# ---------------------------------------------------------------------------
d.add_heading("B. Install TizCat into C:\\Program Files\\TizCat", level=1)
steps([
    "On the other computer, open the tizcat folder and double-click **Install TizCat.cmd**.",
    "If Windows shows **Windows protected your PC**, click **More info**, then **Run anyway** "
    "(TizCat is not signed with a certificate yet).",
    "The window copies the zip to the computer (about 219 MB), then Windows asks **Do you want to allow "
    "this app to make changes to your device?** Click **Yes**.",
    "Wait for **Done. Double-click TizCat on your desktop to start it.** Then press any key to close the window.",
])
para("What the installer does: it unpacks TizCat into C:\\Program Files\\TizCat, gives Windows' "
     "security sandbox permission to read that folder (TizCat cannot start without it, the same step "
     "Chrome's and Brave's installers take), and puts a TizCat shortcut on your desktop.")
para("No administrator rights? Install into your own folder instead. Open PowerShell and run:")
code("powershell -ExecutionPolicy Bypass -File \"G:\\My Drive\\ai\\tizcat\\Install-TizCat.ps1\" "
     "-NoAdmin -Target \"$env:LOCALAPPDATA\\TizCat\\App\"")
para("Everything below then uses that folder in place of C:\\Program Files\\TizCat.")

# ---------------------------------------------------------------------------
d.add_heading("C. The desktop shortcut", level=1)
para("The installer makes it for you. To make it by hand (or again after deleting it):")
steps([
    "Right-click an empty spot on the desktop, choose **New**, then **Shortcut**.",
    "In **Type the location of the item**, paste this whole line, then click **Next**:",
])
code("powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "
     "\"C:\\Program Files\\TizCat\\Start-TizCat.ps1\"")
steps([
    "Name it **TizCat** and click **Finish**.",
    "Right-click the new shortcut, choose **Properties**, then **Change Icon...**, click **Browse**, pick "
    "**C:\\Program Files\\TizCat\\chrome.exe**, and click **OK** twice.",
    "Optional: right-click the shortcut, choose **Show more options**, then **Pin to taskbar**.",
], start=3)
para("Why the shortcut does not point straight at chrome.exe: Start-TizCat.ps1 also starts Yuzal's helper "
     "(section E) and keeps TizCat's profile apart from Chrome's.")

# ---------------------------------------------------------------------------
d.add_heading("D. First start and your bookmarks", level=1)
steps([
    "Double-click **TizCat** on the desktop. The first time, a welcome page appears; you can close it.",
    "Click the **profile button** (top right), then **TizCat sign-in and sync**.",
    "On account.tizcat.com, log in with **hamid@tizcat.com** (or ramona@tizcat.com) and your TizCat password. "
    "Sync turns on by itself, and your bookmarks and settings arrive within a few seconds.",
    "Check: the toolbar shows the **TizCat Rewards** (cheetah) and **JibWallet** buttons, and Yuzal's button.",
])
para("This is the same as Step 8.3 in emails_1.docx (\"Get everything on another TizCat\").")

# ---------------------------------------------------------------------------
d.add_heading("E. Yuzal's helper (Python)", level=1)
para("Yuzal's AI answers come through a small Python program that runs beside TizCat. Start-TizCat.ps1 "
     "copies it to **%LOCALAPPDATA%\\TizCat\\Yuzal helper** (it writes its logs and memory there) and "
     "starts it in the background. It needs Python once:")
steps([
    "Download Python 3.12 or newer from **python.org/downloads** (Windows installer, 64-bit).",
    "On the installer's first screen, tick **Add python.exe to PATH** and keep **py launcher** ticked, "
    "then click **Install Now**.",
    "Close TizCat and start it again from the desktop shortcut. The helper's first start installs its "
    "Python packages by itself; this takes a few minutes and needs the internet.",
    "Check: in TizCat, open **http://127.0.0.1:5050/api/health**. It should show **\"ok\": true**.",
])
para("Optional, to install the packages beforehand, in PowerShell:")
code("py -3 -m pip install -r \"$env:LOCALAPPDATA\\TizCat\\Yuzal helper\\requirements.txt\"")
para("The microphone's speech recognition downloads its own small model the first time you use it.")

# ---------------------------------------------------------------------------
d.add_heading("F. Connect Claude (your Claude.ai account)", level=1)
para("Yuzal uses Claude through the **Claude Code** app, logged in with your Claude.ai account, the same "
     "account as on this computer. There is no key to copy.")
steps([
    "Open **PowerShell** (Start, type PowerShell, open **Windows PowerShell**).",
    "Install Claude Code with Anthropic's installer:",
])
code("irm https://claude.ai/install.ps1 | iex")
steps([
    "Close PowerShell, open a new one, and type **claude**, then press Enter.",
    "A browser page opens: log in with your **Claude.ai account**. Back in PowerShell, type **/exit**.",
    "Check: **claude --version** prints a version number.",
    "Restart TizCat. In Yuzal's settings, choose the engine **Full Claude** or **Efficient Claude**.",
], start=3)
para("If the installer above is blocked, the alternative is Node.js (nodejs.org) and then "
     "**npm install -g @anthropic-ai/claude-code**.")

# ---------------------------------------------------------------------------
d.add_heading("G. Connect Gemini (your Google account)", level=1)
para("Yuzal uses Gemini with an API key from Google AI Studio. The key belongs to your Google account, "
     "so you can copy the same key, but a separate key for each computer is better: you can then remove "
     "one without touching the other.")
steps([
    "Open **aistudio.google.com/apikey**, sign in with the same Google account, and click **Create API key** "
    "(or copy your existing one).",
    "Save it on the other computer as a Windows setting: Start, type **environment**, open **Edit environment "
    "variables for your account**, click **New**, and enter Variable name **GEMINI_API_KEY** and the key as "
    "the value. Click **OK** twice.",
    "Restart the computer (Yuzal's helper keeps running in the background and reads the key when it starts).",
    "In Yuzal's settings, choose the **Gemini** engine.",
])
note("Keep the key only on that computer. Never put it in the shared Drive folder, a document or an email.")

# ---------------------------------------------------------------------------
d.add_heading("H. Local AI: Ollama and Google's Gemma", level=1)
para("For private documents, Yuzal can use a local engine: the AI runs on the computer itself, free, and "
     "nothing leaves it. TizCat uses **Ollama** with these models:")
table(["Yuzal's engine", "Model", "Download", "Notes"], [
    ["Efficient local, and reading screenshots and pages", "**gemma3:4b** (Google's Gemma 3)", "3.3 GB",
     "Install this first. 8 GB of memory is enough."],
    ["Full local", "**llama3.1:8b**", "4.9 GB", "16 GB of memory recommended."],
    ["Optional, larger", "qwen3.5:9b, qwen3:14b", "6.6 GB, 9.3 GB",
     "Only on a computer with 16 to 32 GB of memory or a strong graphics card."],
], [1.9, 1.7, 0.9, 2.2])
steps([
    "Download **Ollama for Windows** from **ollama.com/download** and install it. It runs in the system tray.",
    "Open PowerShell and download the models:",
])
code("ollama pull gemma3:4b")
code("ollama pull llama3.1:8b")
steps([
    "Check: **ollama list** shows both models.",
    "Restart TizCat. In Yuzal's settings, choose **Efficient local (Ollama, fast)** or **Full local (Ollama)**.",
], start=3)
para("Ollama must be running (its icon in the tray) whenever Yuzal uses a local engine. Yuzal picks the "
     "models above by herself; nothing else needs setting.")

# ---------------------------------------------------------------------------
d.add_heading("I. Updating TizCat on the other computer", level=1)
para("The copy does not update itself. When a newer TizCat-*.zip is put in the shared folder:")
steps([
    "Close every TizCat window on the other computer.",
    "Double-click **Install TizCat.cmd** again. It installs the newest zip in the folder.",
])
para("Your bookmarks, settings and Yuzal's memory are kept: they live in %LOCALAPPDATA%\\TizCat, not in "
     "C:\\Program Files.")

# ---------------------------------------------------------------------------
d.add_heading("J. If something goes wrong", level=1)
table(["What you see", "What to do"], [
    ["Windows protected your PC", "Click **More info**, then **Run anyway**."],
    ["Nothing happens when you double-click the shortcut",
     "Open PowerShell and run the shortcut's line from section C (without -WindowStyle Hidden) to see the message."],
    ["TizCat closes at once, or says the sandbox cannot access a file",
     "Run **Install TizCat.cmd** again: its permission step was missed."],
    ["Yuzal says her helper or backend is not running",
     "Python is missing or not on PATH: install it as in section E, then restart TizCat."],
    ["Claude Code CLI not found", "Do section F again; **claude --version** must work in a new PowerShell."],
    ["Gemini needs an API key", "Do section G again and restart the computer."],
    ["No local model, or Ollama errors", "Start Ollama, then check **ollama list** (section H)."],
    ["No TizCat Rewards or JibWallet buttons in the toolbar",
     "The profile may be damaged from an interrupted first start. Close TizCat, rename "
     "%LOCALAPPDATA%\\TizCat\\User Data to User Data old, start TizCat and sign in again (section D); "
     "sync brings your bookmarks back."],
    ["\"Action required\" next to the menu button",
     "Chromium asking about Google's Drive launcher extension, which it adds to new profiles. Open the menu "
     "and remove or keep it; it is harmless."],
], [2.5, 4.2])

d.save(OUT)
print("saved", OUT)
