# For the tizcat.com project: the Local AI page

Yuzal now links to **https://www.tizcat.com/local-ai** (with `#<model id>`
for one model) from her local AI setup, and opens it once by herself the
first time she suggests a model, but only if the page answers. The page is
written; it needs publishing from the tizcat.com project.

1. Copy `local-ai.html` (this folder) to `servers\web\site\pages\local-ai.html`.
   It holds only the page's content, in the site's usual classes
   (page-hero, section, steps, grid, card, callout), and every model card has
   the id Yuzal links to (`qwen3.5-0.8b`, `qwen3.5-2b`, `qwen3.5-4b`,
   `qwen3.5-9b`, `gemma-4-e4b`, `gemma-4-12b`, `gemma-4-26b-a4b`,
   `gpt-oss-20b`).
2. Add it to `site.json` "pages":

       { "path": "/local-ai", "file": "local-ai.html", "title": "Local AI in TizCat: Qwen, Gemma and gpt-oss on your PC", "label": "Local AI",
         "description": "How Yuzal suggests, installs and runs an AI model on your own PC, with nothing sent anywhere: Qwen3.5, Gemma 4 and gpt-oss, the versions TizCat tests, and what each needs." }

   and to the footer's "Product" column after "/yuzal".
3. The Yuzal page (`yuzal.html`) still describes the local engine as Ollama
   ("through Ollama", "Ollama, for example qwen3:8b", "About 16 GB of memory
   is recommended"). Since 2026-12-09 the local engine is TizCat's own
   (llama.cpp, installed by Yuzal on request, with a model she suggests for
   the PC), and for now it is the only engine Yuzal uses: the cloud rows can
   get a "Coming soon..." badge, as the site does for undecided things. Link
   the local engine card to /local-ai.
4. Deploy: `deploy.ps1 web`, then check https://www.tizcat.com/local-ai and
   https://www.tizcat.com/local-ai#qwen3.5-9b.
