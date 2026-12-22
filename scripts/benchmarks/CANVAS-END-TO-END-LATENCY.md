# Canvas end-to-end latency routing observation, 2026-10-21

This independently repeats the original frozen five-case canvas corpus with Astra-high ordinary requests versus DeepSeek-low typed requests using **per-request** `provider.sort: "latency"`. Production routing/configuration was not changed. It does not multiply a component speedup by a prior app result.

All **30 trials / 15 pairs passed** the original exact state, operation/proposal, delivery, scope and no-extra-domain-write checks. Both arms retained the same three permitted canvas tools. No failed sample was replaced. Order was baseline-first, candidate-first, baseline-first.

| Observed metric | Astra ordinary | DeepSeek-low + latency sort |
| --- | ---: | ---: |
| Admission-to-delivery p50 | 15.327 s | 1.361 s |
| Admission-to-delivery p95 | 33.145 s | 3.628 s |
| Committed model responses | 63 | 15 |
| Reported upstream provider | Not measured for Codex | Together, 15/15 |

Median paired speedup was **10.127×**; pooled mean speedup was **9.684×**. **7 of 15 pairs were below 10×.** The 33.145 s Astra case used seven model responses; it remains in the results rather than being excluded as an inconvenient outlier. Quantization and exact upstream endpoint variants remain unknown.

Round-level median paired speedups were **11.72×**, **9.86×**, and **9.14×**. These observations do not establish uniform tenfold speed, whole-system generation speed, or a guarantee of quality across other prompts.

## Measurement environment warning

The shared review runtime was rebuilt during round three:

- Round 1: 15:56:43.955–15:58:09.193 UTC.
- Round 2: 15:58:58.337–16:00:20.177 UTC.
- Round 3: 16:00:56.309–16:02:40.502 UTC.
- Release owner reported durable-host build activity at **16:01:33.315–16:01:34.749 UTC**, with `dist/models.js` mtime 16:01:34.543 UTC.

The four startup artifact hashes recorded by the runner matched across rounds. They did **not** include `models.js` or the full dependency graph. The script's awaited top-level host import, and the host index's static `buildModels` reexport, establish that this static module had loaded before round three's start timestamp; every trial calls that same imported function. This does not prove a completely frozen dependency environment, and round three is therefore explicitly marked as exposed to a shared-runtime write. It was neither restarted nor removed.

The write-preceding first two rounds contain 10 pairs with median speedup 10.71×; this is **not** a substitute three-round qualification. Parts of rounds one/two also overlapped a separate semantic qualification workload; provider traffic was not controlled. Further acceptance requires separately authorized measurements against a frozen immutable release root, preserving these observations.

## Reproduction

The default runner behavior and original corpus remain unchanged. The optional final argument activates request-local routing:

```sh
node scripts/benchmark-canvas-end-to-end.mjs \
  /absolute/frozen-compiled-runtime \
  /absolute/models.json \
  /absolute/read-only-auth.json \
  /absolute/new-output.json \
  all baseline-first latency
```

Use a distinct output file for each repetition and reverse order with `candidate-first` for one round. The policy and hash, captured wire fields, actual SSE provider observations, usage, runtime artifact hashes, and exact effects are retained per report. No provider or quantization is inferred from the generic SDK name `openrouter`.

`firstProviderEventFromAdmissionMs` measures the first parsed SSE event. `firstProviderTokenFromAdmissionMs` is the first raw content/reasoning marker, including a nonempty reasoning-details array; it is not a guaranteed tokenizer timestamp. `firstTextFromAdmissionMs` measures the first nonempty visible text delta. Final delivery is observed by the same 25 ms polling loop as the original benchmark. The independent component experiment provides the stricter SDK text/thinking-delta TTFT measurement.

Evidence is in [`evidence/canvas-e2e-latency-20261021`](evidence/canvas-e2e-latency-20261021/). Raw thinking/content is omitted from public evidence, with source and model-entry hashes retained. **`qualificationAccepted` remains false** for this observed dataset because of the provenance limitation and the unresolved broader acceptance scope.
