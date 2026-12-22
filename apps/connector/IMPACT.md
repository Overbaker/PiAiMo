# Connector implementation impact evidence

The parent agent ran upstream GitNexus impact on `DeviceSession`, `CloudArtifacts`, `RouterAdapter`, and `catalogOperations` before the compatibility/file-policy refinements. The reported Oracle snapshot was indexed at `2026-09-04T11:03:52.894Z`, commit `1c04b82516dff79d45269d968021aae17043ee04`. Results were `NotFound` / `UNKNOWN`: these TypeScript app symbols were added during the current work and are absent from that index. This is not a low-risk result or a complete indexed blast-radius analysis.

`main` resolves to older test/reference-client entry points in that index, not `apps/connector/src/main.ts`; those existing entry points and both canonical Router source copies were left unchanged. Current source callers were checked directly:

| Changed symbol | Current callers / affected behavior |
|---|---|
| `DeviceSession.welcome` | `DeviceSession.receive`, session/integration tests; acceptance of additive handshake response fields |
| `DeviceSession.receive` | `ConnectorChannel.connect`, session/integration tests; commands remain strict, server diagnostic/heartbeat responses are additive |
| `CloudArtifacts.json` | `CloudArtifacts.download`, `CloudArtifacts.upload`; consumed artifact/error responses accept additive fields |
| `CloudArtifacts.upload` | `ConnectorEngine.deliverRaw`, artifact tests; projects known artifact reference fields before strict producer validation |
| Connector CLI `main` | This app's executable entry guard; pairing credential response and saved-response validation |
| `catalogOperations` | `RouterAdapter.discover`; usable operation catalog, file-input policies, visible restrictions |
| `RouterAdapter.discover` | `RouterAdapter.prepare`, `DeviceSession.receive`, adapter tests; current targets and filtered capability catalog |
| `RouterAdapter.prepare` | `ConnectorEngine.dispatch`, adapter tests; all steps validated before the one permitted dispatch |

No C# function, existing reference-client symbol, shared protocol definition, or dependency lockfile was changed by the Connector agent. Generated client packaging checks source parity and provenance on each build/test. Validation after these refinements: `npm run build -w @aimo/connector` and `npm run test -w @aimo/connector` passed, with 26 tests including compatibility, file policies, pre-dispatch sequence refusal, durable execution, and reference-wire framing. The additive upload-reference regression first reproduced a strict-producer incompatibility, then passed after known-field projection. Windows/P0 and actual cloud/model acceptance remain separate requirements.
