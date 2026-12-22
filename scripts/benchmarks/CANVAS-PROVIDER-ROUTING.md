# Canvas provider routing exploration, 2026-10-21

This is an exploratory **reused-fixture** comparison, not heldout qualification or app end-to-end acceptance. Six V2 and six V3 cases were frozen before requests, unchanged, and tested twice with the same qualified DeepSeek-low model, prompt and scorer. There were exactly 48 requests, at most two concurrent. Both variants passed **24/24** semantic checks.

The sole payload difference was per-request `provider.sort: "latency"`; all other provider fields, quantization preferences, reasoning, model ID, and prompt were unchanged. Every captured payload passed the comparison with only `provider.sort` removed. No production configuration changed. Model ID: `deepseek/deepseek-v4.1-flash-1017`, reasoning: `low`, SDK: 1.1.0, retries: 0, deadline: 5 seconds.

| Observed timing | Default p50 / p95 | Latency-sort p50 / p95 |
| --- | ---: | ---: |
| First nonempty token, thinking or text | 827.73 / 1986.31 ms | 597.17 / 1152.09 ms |
| First visible text | 1350.79 / 2612.09 ms | 784.39 / 1763.51 ms |
| Complete response | 1444.83 / 2740.53 ms | 822.92 / 1853.09 ms |

Median paired speedup was **1.42×** for first token and **1.68×** for complete response. Latency sorting was faster in **17/24** complete-response pairs, not every request. These measurements cannot be multiplied by the earlier app benchmark's 7.70× to claim a measured end-to-end gain.

Actual provider names were present in raw SSE `provider` / `provider_name` fields:

- Default: Together 3, InferenceNet 10, Relace 5, Morph 2, Cloudflare 2, Decart 2.
- Latency sort: Together 20, InferenceNet 3, Relace 1.

No generation metadata lookup was needed. `openrouter` in the SDK model identity was never treated as an upstream provider. Endpoint variant and actual quantization remain **unknown**, so identical model slugs are not proof of identical serving conditions or universally unchanged quality. Reported output/reasoning tokens were 2039/1538 for default and 2335/1751 for latency sorting; reasoning is included in output.

OpenRouter documents per-request provider sorting and filtering, but performance preferences are not guarantees; quantization can affect task quality. See the [official provider routing guide](https://openrouter.ai/docs/guides/routing/provider-selection) and [latency guide](https://openrouter.ai/docs/guides/best-practices/latency-and-performance). This experiment observed a benefit under its conditions only.

## Reproduction

```sh
node --import tsx scripts/benchmark-canvas-provider-routing.ts \
  /absolute/compiled-sdk-1.1-runtime \
  /absolute/models.json \
  /absolute/read-only-auth.json \
  /absolute/new-output.json
```

The runner refuses an existing output path, freezes expectations and policy/prompt hashes before requests, retains all failures without replacing them, keeps credential refreshes in memory, and invokes official session-resource cleanup after completion. It does not store raw thinking text. The fixture `split` fields retain their historical source labels; the report's explicit reused-fixture scope governs this run.

Evidence: [`evidence/provider-routing-20261021/report.json`](evidence/provider-routing-20261021/report.json), [`summary.json`](evidence/provider-routing-20261021/summary.json), and `manifest.json`. Fresh semantic qualification and real app end-to-end validation are separate next steps; production remains on DeepSeek-low with default routing until those gates pass.
