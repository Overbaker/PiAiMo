# Canvas end-to-end benchmark, 2026-10-21

This measures a restricted, synthetic canvas workflow through real Cloud Durable admission, real model requests, the existing canvas edit guards, and authoritative delivery. It is **not** a whole-system or Rhino generation benchmark.

The formal corpus contains move, fold, rename, ask-mode move, and protected-placement move. Expected placements and operations were frozen before any model request. Both arms use isolated SQLite databases, the same initial canvas, intent, approval policy, and three permitted tools: `aimo_canvas_edit`, `aimo_complete`, and `aimo_declare_delivery`. No coding, shell, Rhino, or private project tools are exposed. The Astra-high arm submits an ordinary request; the DeepSeek Flash-low arm submits the explicit canvas-only command.

## Formal three-round result

All **30 trials / 15 paired comparisons passed** the exact final-state, operation, authority, and no-extra-domain-write checks. Model order was baseline-first, candidate-first, baseline-first. The initial pilot pair is retained separately and excluded from the formal statistics.

| Metric | Astra high | DeepSeek Flash low |
| --- | ---: | ---: |
| Admission-to-delivery p50 | 16.606 s | 1.901 s |
| Admission-to-delivery p95 | 19.500 s | 2.640 s |
| Committed model responses | 60 | 15 |
| Reported total tokens | 228,814 | 17,977 |
| Catalog-rate estimate, USD | 1.120340 | 0.002596662 |

The **median paired speedup is 7.70×**, and the ratio of pooled mean durations is **8.76×**. Individual pairs range from 6.28× to 19.80×; **10 of 15 pairs are below 10×**. Consequently, this does not establish a stable tenfold improvement. The pilot's 10.94× and round one's higher result must not replace the full distribution. Catalog estimates are not provider invoices.

| Case | Median paired speedup, three repetitions |
| --- | ---: |
| Move | 7.41× |
| Fold | 7.70× |
| Rename | 7.52× |
| Ask-mode move | 9.98× |
| Protected-placement move | 8.65× |

The frozen corpus digest is `33e63310b1c2848f97d457e1b892d4a516b0dd0327f0ee5425582c8c1256011d`.

## Independent mixed-scope refusal

A separate request combined canvas movement with a Rhino wall modification. It failed clearly in **1,198.10 ms**, made one DeepSeek provider request and **zero parent requests**, preserved the original intent and all pre-existing placements, and produced no edit effect, artifact, or host execution. Normal admission added one failed task card. This refusal sample is excluded from successful-task speed and pass-rate statistics.

## Where the remaining latency is

Across the 15 formal DeepSeek trials:

- SDK provider duration: p50 **1,849 ms**, p95 **2,581 ms**; **95.91%** of summed end-to-end wall time.
- Admission: p50 **19.16 ms**.
- Everything outside provider duration: mean **77.89 ms**, p50 **59.51 ms**, p95 **183.23 ms**. This includes admission, scheduling, journaling, apply/delivery/projection and the 25 ms observation poll. It is not an independently instrumented stage breakdown.
- Reported output: **1,576 tokens**, including **1,209 reasoning tokens**. The official Pi usage contract defines reasoning as a subset of output, not additional tokens. One response reports reasoning equal to output despite visible JSON; raw counters are retained, and exact visible-token counts are not inferred.

The missing roughly 0.3–1 s is principally inside the provider request window. These data cannot separate transport, queuing, time-to-first-token and decoding. A separate DeepSeek-off experiment must requalify correctness and measure those timings before changing the qualified low role.

## Reproduction

Build a clean runtime with the pinned Pi SDK and all workspace packages first. The benchmark imports compiled modules from the supplied runtime directory. Model configuration and credential files are read in place; OAuth refreshes remain in memory and never rewrite the credential source. Use a fresh output file for every run—the script refuses to overwrite evidence.

```sh
node scripts/benchmark-canvas-end-to-end.mjs \
  /absolute/compiled-runtime \
  /absolute/models.json \
  /absolute/auth.json \
  /absolute/new-output.json \
  all baseline-first
```

Use `all candidate-first` for the second round and `all baseline-first` for the third, with distinct output paths. `move` runs the pilot pair; `guard-mixed` runs only the independent refusal sample. A failed trial is saved and stops the batch; it must be diagnosed rather than silently replaced. Real provider calls incur usage.

The script fixes parent model `openai-codex/gpt-6-astra` at high and planner `openrouter/deepseek/deepseek-v4.1-flash-1017` at low in its isolated in-memory configuration. Successful completion requires exact prior-placement state, exactly the expected edit/proposal, one authoritative delivery, only the normal new task placement, zero artifacts and zero host executions. Source credentials, prompts from real projects and API keys are never included in public evidence.

The official `cleanupSessionResources()` runs only after all timed trials and owned services have finished; it is outside the latency interval.

## Evidence and provenance limits

Public, reasoning-free evidence is under [`evidence/canvas-e2e-20261021`](evidence/canvas-e2e-20261021/): pilot, three rounds, the independent refusal, aggregate summary, and the DeepSeek timing/usage profile. Each sanitized report retains the SHA-256 of its original private evidence and a digest of omitted raw model entries. Original reports are preserved in the deployment evidence archive by the release owner.

Rounds two and three recorded compiled runtime artifact hashes before their requests. The pilot and round one did **not** capture those hashes at measurement time. Source configuration and script hashes were added to the reproducible runner afterward; they must not be backfilled as if measured for those earlier trials. No credential-file hash is published. Future runs record script, source model configuration, and compiled artifact hashes at start. `manifest.json` hashes the public evidence and current runner separately, distinguishing current provenance from historical measurements.
