# Independent immutable-release canvas check, 2026-10-21

This additional matched round used the explicit immutable release directory
`/opt/aimo/releases/20261021T153359Z-scopedcanvas-2adfe2a2`, never the `current` symlink or development review tree. No other paid experiment was launched concurrently by this runner. The original five case expectations, tools, low thinking setting, and request-only latency routing were unchanged.

Before the first model request, the runtime realpath, complete `SOURCE.json` and its hash, all **2,058 files** under **15 @aimo workspace dist directories**, and workspace aliases were frozen. This is a superset of loaded workspace modules and includes `packages/durable-host/dist/models.js`. After all ten trials, the same files and SOURCE were verified again: **no differences**.

- Source commit: `2adfe2a2b4fc8f9d9a2e602b913e7fdd42010b79`.
- Workspace dist digest: `d01048f31cf95b118f09a3a7c40d5854f2baac7100123d623f7aac01a1d1f741`.
- Order: DeepSeek candidate first, then Astra, for each case.
- Result: **10/10 trials passed** strict state, delivery and authority checks.

| Case | Astra delivery | Deep-low + latency delivery | Paired speedup |
| --- | ---: | ---: | ---: |
| Move | 15.421 s | 3.443 s | 4.48× |
| Fold | 16.486 s | 1.583 s | 10.42× |
| Rename | 17.141 s | 1.126 s | 15.23× |
| Ask-mode move | 17.022 s | 0.915 s | 18.59× |
| Protected-placement move | 14.640 s | 1.418 s | 10.33× |

The standalone median paired speedup is **10.415×**; pooled mean speedup is **9.512×**. All five DeepSeek responses reported Together in SSE; endpoint variant and quantization remain unknown. One pair is below tenfold, so this is not a uniform-speed guarantee or whole-generation acceptance.

The four artifact hashes recorded by earlier rounds 1/2 match this release. Those earlier rounds did not record `models.js` or the complete dependency manifest, however. Their complete historical identity cannot be reconstructed from four hashes, so this round is **not silently merged** with them into a purported immutable three-round qualification. The earlier round-three shared-runtime-write warning remains permanently attached to that evidence.

Evidence under [`evidence/canvas-e2e-latency-immutable-20261021`](evidence/canvas-e2e-latency-immutable-20261021/) includes full pre/post manifests, the sanitized trial report, summary and file hashes. Raw reports retain all model usage and remain in the release owner's private deployment archive.

To repeat, select a new immutable release root and new output files, freeze and later verify all workspace dist files plus SOURCE as shown in the manifests, then invoke the unchanged benchmark:

```sh
node scripts/benchmark-canvas-end-to-end.mjs \
  /absolute/immutable-release \
  /absolute/models.json /absolute/read-only-auth.json \
  /absolute/new-output.json all candidate-first latency
```

Credential sources are read-only; routing is injected only into the isolated canvas request. The source model configuration and runner hashes are retained in the pre-manifest. The recorded artifact set covers workspace dist, not a claim that every operating-system or transitive third-party dependency was byte-frozen.
