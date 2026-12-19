# Yuzal's local AI

Since 2026-12-09 Yuzal answers only with an AI model on the person's own PC
(`LOCAL_ONLY` in `yuzal\panel.js` and `yuzal\settings.js`; the cloud and
Ollama routes are still in the code, switched off). TizCat is installed with
no AI in it. The first time someone opens Yuzal:

1. She asks whether she may check the PC. Yes: the helper reads its memory,
   processor, graphics cards (through DirectX, the only source that reports
   more than 4 GB correctly) and free disk space. No, or the check fails: a
   short form asks for the same details.
2. `yuzal\lib\localai_pick.js` judges every model in the catalog for that PC:
   where it would run (all on the graphics card, split with the PC's memory,
   or on the processor), how long one answer about a page should take, and
   the settings to run it with (context size, graphics card on or off,
   threads). It suggests the strongest model that answers within about 15
   seconds.
3. The panel links to www.tizcat.com/local-ai, which explains the models (and
   opens it once, the first time, if the page is there).
4. Install downloads the engine and the model from TizCat's GitHub releases,
   checks every part and every whole file against its SHA-256, and starts it.

## The parts

| Part | Where | What it does |
|---|---|---|
| The helper | `localai\TizCatLocalAI.cs`, built by `localai\build.ps1` into `%LOCALAPPDATA%\TizCat\Local AI\helper\tizcat-local-ai.exe` | A small Windows program (C# 5, .NET Framework 4.8, compiled with the `csc.exe` every Windows 10 and 11 has). Chromium starts it for Yuzal through native messaging (`com.tizcat.localai`, registered under `HKCU\Software\Chromium\NativeMessagingHosts`, which TizCat reads; only Yuzal's extension ID may start it). Requests: `hello`, `hardware`, `catalog`, `install`, `progress`, `cancel`, `remove`, `remove_all`, `start`, `stop`, `status`, `log`, and `ocr` (since helper version 2: the text in a screenshot, read by Windows.Media.Ocr, which is looked up while running so no Windows SDK is needed). |
| Downloads | the helper, as `tizcat-local-ai.exe --worker <id>` | A second copy, started through the shell so it holds none of Chromium's pipes, so a download goes on when the panel closes. Resumes with HTTP ranges; one at a time per model (a named mutex); progress in `status\<id>.json`. |
| The engine | `%LOCALAPPDATA%\TizCat\Local AI\engine\vulkan` and `\cpu` | llama.cpp's `llama-server`, both Windows builds. Started on 127.0.0.1 at a free port with a random key (`--api-key-file`), one slot, the model's own chat template, and `--sleep-idle-seconds 1800` so its memory is handed back after half an hour without questions. The Vulkan build is tried first; if it stops while loading (no Vulkan driver, say), the processor build is used. llama.cpp's own `--fit` decides how much goes on the card. |
| Models | `%LOCALAPPDATA%\TizCat\Local AI\models\<id>` | The GGUF files, plus `installed.json` (the catalog entry it came from). Removing deletes the folder. |
| The catalog | `catalog.json` in github.com/jasonmichigan/tizcat-models (a copy in `localai\catalog.json`) | Made by `localai\make_catalog.py`. The helper fetches it (at most every six hours, cached), offers only entries whose `min_helper` it meets, and downloads only from that repository's releases. |
| Yuzal's side | `yuzal\lib\localai.js`, `localai_pick.js`, `localai_page.js`, `yuzal\setup.js` | Talks to the helper (`chrome.runtime.sendNativeMessage`) and straight to the engine (`/v1/chat/completions`), with the short prompt for small models that was Jeep's `webd_local.py`. No Python needed. |

Jeep's Python helper is now optional: when it runs, the panel also offers
voice, attached files, chat history and the PDF snapshot; when it does not,
those buttons are hidden and the panel keeps its settings in
`chrome.storage.local`.

## Making a new model version available

1. `fetch_sources.py <staging>` (pin the new revision in it first): downloads
   from Hugging Face and checks each file against the published SHA-256.
2. `test_models.py <staging> <engine dir> <ids>`: loads each model on the
   test PC and checks that it answers with thinking off, uses Yuzal's JSON
   format (chat and an action), and reads a picture; records memory and
   speed. `bench_turn.py` times a full Yuzal turn on the card and on the
   processor.
3. `make_catalog.py <staging> C:\tizcat-models`: splits files over 1.9 GB
   (GitHub's limit is 2 GiB per release file), writes `catalog.json` and the
   upload list. Raise the model's `version` in `MODELS` so it gets a new
   release (`<id>-v2`); never replace the files of a published release.
4. `upload_releases.py <staging>`: creates the releases and uploads the files
   (resumable; the GitHub sign-in is git's own, never printed). Then commit
   and push `catalog.json` in `C:\tizcat-models`, and copy it to
   `localai\catalog.json` here.

A new engine build: change `ENGINE_TAG` in `fetch_sources.py` and run the
model tests again with it; every model entry names the engine it was tested
with (`min_engine`).

## Testing

- `node --test tizcat\tests\localai-unit.test.mjs`: the model choice for
  several kinds of PC (against `localai\catalog.json`), how a model's reply is
  read, and the page as the model sees it.
- The helper alone: `tizcat-local-ai.exe --cmd "{\"cmd\":\"hardware\"}"`.
  `TIZCAT_LOCALAI_ROOT` points it at a test folder, `TIZCAT_LOCALAI_CATALOG`
  at a test catalog (a `file:///` address works) and `TIZCAT_LOCALAI_ALLOW` at
  the place that catalog's files may come from. Chromium never sets these.
- What was measured on the test PC is in `MODELS_TESTED.md`.
