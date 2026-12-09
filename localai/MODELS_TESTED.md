# Local models, as tested

Every model TizCat offers was loaded and checked on the test PC before it
went into the catalog. Made by `test_models.py` and `bench_turn.py`;
this page by `report_tests.py`.

**Test PC:** Windows 11 laptop, Intel Core i7-14700HX (20 cores), 32 GB
of memory, NVIDIA RTX 2000 Ada laptop graphics with 8 GB. **Engine:**
llama.cpp b13099, the Vulkan build (graphics card) and the processor-only
build. Files: the makers' originals, checked against Hugging Face's
SHA-256 (`sources.json`).

## The checks

1. A plain question with thinking off: it must answer, with no thinking text.
2. Yuzal's JSON reply to a question about a page (chat, no actions).
3. Yuzal's JSON reply to "go to bbc.com" (it must produce a navigate action).
4. A picture with the number 42 and a red circle (models that see).

The checks use a shorter instruction than Yuzal sends, without its worked
examples, so they are a little harder than real use.

| Model | Plain answer | Page question | Action | Picture | Layers on the 8 GB card | Context memory per 1K tokens |
|---|---|---|---|---|---|---|
| Qwen3.5 0.8B | yes | yes | **no** | **no** | 26/26 | 12.0 MB |
| Qwen3.5 2B | yes | yes | **no** | yes | 25/25 | 12.0 MB |
| Qwen3.5 4B | yes | yes | yes | yes | 33/33 | 32.0 MB |
| Qwen3.5 9B | yes | yes | yes | yes | 33/33 | 32.0 MB |
| Gemma 4 E4B | yes | yes | yes | yes | 43/43 | 16.0 MB |
| Gemma 4 12B | yes | yes | yes | yes | 39/49 (rest in memory) | 16.0 MB |
| Gemma 4 26B | yes | yes | yes | yes | 31/31 (rest in memory) | 20.0 MB |
| gpt-oss 20B | yes | yes | yes | does not see | 25/25 (rest in memory) | 24.0 MB |

## One Yuzal turn

A page of about 3,700 tokens (a long news page with 90 links) and Yuzal's
instructions in, a short JSON reply out; the second of two turns, without
reusing the first one's work. Real pages are usually shorter: Yuzal sends at
most 3,500 characters of a page (1,800 when the model runs on the processor).

| Model | Graphics card: reads (tokens/s) | writes | seconds | Processor only: reads | writes | seconds |
|---|---|---|---|---|---|---|
| Qwen3.5 4B | 2052.1 | 45.4 | 3.9 | 43.2 | 5.7 | 102.1 |
| Qwen3.5 9B | 1193.1 | 27.0 | 5.3 | 33.1 | 4.1 | 125.5 |
| Gemma 4 E4B | 3030.8 | 47.7 | 2.5 | 82.8 | 6.9 | 53.2 |
| Gemma 4 12B | 454.1 | 9.5 | 15.4 |  |  |  |
| Gemma 4 26B | 215.2 | 12.6 | 22.7 |  |  |  |
| gpt-oss 20B | 387.0 | 12.9 | 19.6 |  |  |  |

Processor-only runs were stopped for Gemma 4 12B, and not made for Gemma
4 26B and gpt-oss 20B, because the PC ran short of memory; Yuzal estimates
those from the other models' measurements.

Gemma 4 12B, Gemma 4 26B and gpt-oss 20B do not fit on the 8 GB card, so
on the graphics-card engine part of them stays in the PC's memory.

## What the checks found

- **Qwen3.5 0.8B:** Answers simple questions, but could not read the picture. With Yuzal's full prompt (check_act.py) it acted on "go to bbc.com", which is one of that prompt's own examples, but not on "open wikipedia". Offered only for very small PCs, and described as basic.
- **Qwen3.5 2B:** Read the picture. With the short check prompt it declined to navigate; with Yuzal's full prompt (check_act.py) it acted on both "go to bbc.com" and "open wikipedia" and answered the page question with no action.
- **Gemma 4 26B:** On the 8 GB card most of its experts stay in the PC's memory. It reads a long page well (215 tokens a second) but short prompts slowly, so its first answers are the slowest.
- **gpt-oss 20B:** Does not read pictures. Thinks before every answer (set to "low" unless Effort asks for more).
