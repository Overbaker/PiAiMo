# Request-scoped worker latency routing — 2026-10-21

One explicitly approved run completed at 2026-10-21T17:56:33.204Z: **18/18 trials and 42/42 worker outputs passed the unchanged deterministic scorer**, with exactly 42 logical model starts (21 per arm). No retry run or additional paid experiment was performed. The new script and both arms used immutable release `993b310bbf8cf439f83a165f94492fe15f1d1a9e` and SDK 1.1.0; each baseline was generated anew in its matched round.

**The 10× objective remains incomplete.** Single-worker paired median is **9.302×**; parallel-task median **5.967×**; dependency-chain median **5.174×**. All nine pairs have median **5.967×** and pooled full-wall speedup **5.371×** (93,776 / 17,460 ms). These are bounded synthetic arithmetic/constraint workloads in the actual SDK Harness with official MemoryStorage, actual worker host services, dependency handoff and final deterministic scoring. They do not establish full generation, Rhino, independent design quality, persistent restart or complete product E2E acceptance. Three rounds per case do not establish population tail behavior.

The comparison is Astra high versus DeepSeek Flash1017 low **plus** request-scoped latency routing. It has no simultaneous DeepSeek default-routing arm, so it does not isolate the routing setting's causal effect. The prior 3.96× default-worker cohort, 8.72× fusion heldout cohort and canvas latency gains are separate observations; none was reused as a matched baseline or multiplied into these results. No online role, configuration, gate or shared provider/registry was modified.

## Full paired wall time

Wall time begins before authentication/setup and ends after worker results are read and checked. Candidate order rotates by `(round + fixtureIndex) modulo 2`.

| Case | Round | Astra ms | DeepSeek latency ms | Paired speedup |
|---|---:|---:|---:|---:|
| single-bill | 1 | 6674 | 1510 | 4.420× |
| single-bill | 2 | 7404 | 796 | 9.302× |
| single-bill | 3 | 7823 | 828 | 9.448× |
| parallel-constraints | 1 | 6205 | 1142 | 5.433× |
| parallel-constraints | 2 | 5961 | 999 | 5.967× |
| parallel-constraints | 3 | 7552 | 1176 | 6.422× |
| dependency-chain | 1 | 19453 | 5978 | 3.254× |
| dependency-chain | 2 | 15893 | 3072 | 5.174× |
| dependency-chain | 3 | 16811 | 1959 | 8.581× |

## Timing and concurrency observations

`Worker ms` begins at accepted benchmark delegation, excluding setup/authentication. Its configured 90-second budget is an accepted-worker-phase budget, not a 90-second whole-trial limit. Model requests have 45-second timeouts; authentication preflight has a 30-second limit. `Model window` spans the first `streamSimple` entry to the last terminal model result and includes local request preparation; it is not provider-only latency. Reservation pre-running delay includes DAG dependencies and is not an isolated provider/capacity queue measurement. Independent parallel packages reached concurrency 3; chain stages remained at 1 under unchanged capacity limits.

| Case | Round | Arm | Setup ms | Worker ms | Model window ms | Peak calls | Max reservation wait ms |
|---|---:|---|---:|---:|---:|---:|---:|
| single-bill | 1 | Astra | 35 | 6639 | 6584 | 1 | 0 |
| single-bill | 1 | DeepSeek latency | 45 | 1465 | 1425 | 1 | 0 |
| parallel-constraints | 1 | DeepSeek latency | 10 | 1132 | 1116 | 3 | 0 |
| parallel-constraints | 1 | Astra | 9 | 6196 | 6184 | 3 | 0 |
| dependency-chain | 1 | Astra | 20 | 19433 | 19424 | 1 | 13351 |
| dependency-chain | 1 | DeepSeek latency | 8 | 5970 | 5961 | 1 | 1735 |
| single-bill | 2 | DeepSeek latency | 10 | 786 | 778 | 1 | 0 |
| single-bill | 2 | Astra | 10 | 7394 | 7387 | 1 | 0 |
| parallel-constraints | 2 | Astra | 11 | 5950 | 5936 | 3 | 0 |
| parallel-constraints | 2 | DeepSeek latency | 6 | 993 | 981 | 3 | 0 |
| dependency-chain | 2 | DeepSeek latency | 10 | 3062 | 3051 | 1 | 2396 |
| dependency-chain | 2 | Astra | 9 | 15884 | 15875 | 1 | 9760 |
| single-bill | 3 | Astra | 8 | 7815 | 7808 | 1 | 0 |
| single-bill | 3 | DeepSeek latency | 8 | 820 | 811 | 1 | 0 |
| parallel-constraints | 3 | DeepSeek latency | 11 | 1165 | 1152 | 3 | 0 |
| parallel-constraints | 3 | Astra | 11 | 7541 | 7528 | 3 | 1 |
| dependency-chain | 3 | Astra | 9 | 16802 | 16791 | 1 | 10580 |
| dependency-chain | 3 | DeepSeek latency | 7 | 1952 | 1943 | 1 | 1229 |

## Usage and retry boundary

Astra: 21 calls, 3,729 input and 1,090 output tokens, zero cache-read tokens, 4,819 total tokens; SDK estimated cost **$0.091790000**. DeepSeek: 21 calls, 3,787 input and 1,951 output tokens, 512 cache-read tokens, 6,250 total tokens; estimated cost **$0.001740186**. Combined estimate: **$0.093530186**. Reasoning counts (517 / 1,444) are subsets, not additional tokens. Costs come from frozen SDK model metadata and are not provider invoices or subscription charges. Provider cache behavior was uncontrolled.

Configured SDK `maxRetries` was zero. Exact expected logical call counts show zero extra logical retries; physical transport retries, WebSocket reconnects or fallback attempts were not independently instrumented and remain **unknown**. All 42 terminal model results were observed. No timeout, fatal interruption, cleanup failure, post-hash failure or output-persistence failure was recorded. The actual upstream provider behind OpenRouter is **unknown**; model/gateway identity and a payload sort preference do not prove which backend served the request or that the backend honored latency ordering.

## Request isolation and evidence

The new runner clones only the concrete request's `Model.compat.openRouterRouting`, preserving prior routing restrictions and adding `sort: "latency"`. It never changes provider IDs, global aliases or shared registry objects. Before dispatch, SDK `ProviderDoc.sessionId` is resolved to a task-owned child conversation, its `aimo.worker` task and `IdentityDoc.workerTaskId`; the role/provider/model/package must match the frozen delegated worker. A different role sharing the same provider/model is denied. All trials report unchanged role-registry metadata.

Zero-paid local verification used the real SDK serializer plus injected `fetch`, then the actual Harness/worker services for the three-stage dependency fixture. Actual serialized HTTP body hashes equal the `onPayload` observer hashes; unscoped requests and the original Model stay unchanged, and nonworker sessions are rejected before fetch. These faux-wire/Harness checks validate the local boundary; they are not live provider or native Rhino acceptance.

The immutable release snapshot covers **3,259 file entries** across all `apps`/`packages`, root source/package manifests and the pinned SDK package trees. Its pre/post digest is identical: `23cddeeb044126bee47c08d1694f412a5f4e4729bc3537b321d05e6c9fd49438`. Exact runner, original runner, fixture, scorer/golden, model configuration and source hashes also match after the run. Auth was read-only with refresh/write/delete disabled; credentials are absent from the evidence.

- Runner: `scripts/benchmark-worker-latency-runtime.ts`, SHA256 `4627830d4e19eb65405c487c7f5320f87cb26411d1511f7d8e576feb9384be6d`.
- Reviewed protocol SHA256: `daf456a2c3bf4f8ad3e7aca057b3c8b91b6c3f95c75bb9d7989baa50b3f9a548`.
- Raw private result SHA256: `64bb07c8b5c2d65f0c58815cb3e8f1f206f7c9ebff78f70cc85c54a927f771e2`.
- Sanitized full per-call and per-trial evidence: [worker-latency-routing-20261021.json](worker-latency-routing-20261021.json).
- Root-only archive (directory 700, files 600): `.aimo-build/worker-latency-runtime-20261021/`; retains original raw/protocol, exact runner and fixtures, faux evidence and `SHA256.json`. No credentials or copied model configuration are included.

The one-shot execution command used the exact reviewed protocol hash and a previously nonexistent output file. Existing output files are refused; frozen-input mismatch refuses execution. The 42-start and per-fixture call ceilings are fail-closed. Unknown/failure outcomes are retained and never authorize automatic replay. This record does not authorize another paid run.
