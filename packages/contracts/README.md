# @aimo/contracts

Consumer responses can use `assertResponse(name, value)` to accept bounded additive optional fields while retaining required fields, discriminants and cross-field invariants. Producers and commands use strict `assertContract`. Unknown event kinds require explicit resynchronization rather than pretending they are known events. Current AiMo dynamic parameter schemas use draft 2020-12; unsupported dialects fail explicitly. Truncated effect arrays retain the current Router convention (empty IDs with exact counts).

The v1 protocol baseline lives in this package (moved from `openspec/changes/aimo-decoupled-workbench-contracts/protocol/` per `aimo-openspec-consolidation` D11):

- `packages/contracts/protocol/schema.json`: JSON Schema draft 2020-12, all public DTO definitions under `$defs`.
- `protocol/openapi.json`: OpenAPI 3.1.1, 33 HTTP operations, authentication and concrete request/response models, plus the authenticated WSS channel declaration.
- `protocol/fixtures.json`: shared valid/invalid handoff examples and a fixed execution digest vector.

Change canonical sources first, then run `npm run build -w @aimo/contracts`. `src/generated` records source paths and SHA-256 hashes and must not be edited directly. `npm run generate:check -w @aimo/contracts` detects drift. JSON shape and types are generated from one source; the small runtime validator additionally enforces relationships JSON Schema cannot express, including matching report/outcome identities, code binding identity, and completed cancellation evidence.

Applications import the public package entries (`@aimo/contracts`, `/web`, `/events`, `/executor`). All entries share the same DTO vocabulary and the same protocol/semantic validators. `/web` and `/events` expose the browser facade, with no runtime schema compiler. Root and `/executor` additionally expose synchronous `assertSchema` for Node consumers of live capability catalogs; its Ajv instance is allocated only on an actual call. No entry imports Pi, Windows, Node networking, or the existing Router client.

Protocol validators are compiled at build time by Ajv standalone. `producer-validators.ts` retains strict request/producer shapes; `consumer-validators.ts` accepts additive response fields and includes precompiled union-branch validators for projection. Browser validation runs under `script-src 'self'` without `unsafe-eval`. Shared cross-field checks remain in one `validate.ts` implementation for both Node and browser consumers. Response projection also follows `allOf`, so events such as `run.finished` preserve compatibility without weakening their terminal-state or identity requirements.

`npm run generate` and `npm run generate:check` cover the standalone outputs alongside types/routes/schema. `validatorProvenance` records the canonical schema hash, both generator sources, pinned Ajv versions/options, and generated producer/consumer source hashes. Runtime helper imports are restricted to Ajv's static string-length/format helpers; the browser graph does not import the Ajv compiler. The blocked-eval regression loads both browser entries and the Node entry with string code generation disabled, checks canonical fixtures/digests and semantic parity, and verifies that only the Node entry exposes live-schema compilation.

```ts
import { assertContract, parseJson, executionDigest } from '@aimo/contracts/executor';
import type { ExecutionSubmit } from '@aimo/contracts/executor';

const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', parseJson(body));
const expected = await executionDigest(submit);
if (expected !== submit.requestDigest) throw new Error('request_conflict');
```

`schemas` maps definition names to their schema fragments. Use `getSchema(name)` for a self-contained schema with its `$defs` when declaring a tool. Node consumers import `assertSchema(observedParameterSchema, domainParameters)` from root or `/executor` for live capability validation; unsupported schema keywords and unresolved references fail closed. These functions validate shape, never project authorization or turn a received/cancel acknowledgement into host success.

`parseJson` rejects duplicate decoded keys at any depth, non-finite numbers, invalid JSON syntax, reserved prototype keys, and unpaired Unicode surrogates. Default limits are 4 MiB UTF-8, depth 64, 100,000 value nodes and 262,144 UTF-16 units per string. The limits are appropriate for control messages; binary artifacts use the separate HTTPS content route. All protocol validators also reject non-JSON objects, getters, cycles and sparse arrays supplied directly by an application.

Execution digests are `sha256:<64 lowercase hex digits>` over UTF-8 canonical JSON: object keys sorted by ECMAScript ordinal order, arrays unchanged, finite numbers serialized using ECMAScript JSON spelling. All immutable submit fields (including `projectId`, `conversationId`, `agentId`, target, absolute deadline, payload and bindings) participate. Only `requestDigest` itself is omitted. Transport `commandId` and `connectionEpoch` belong to the outer envelope and cannot be supplied as submit fields. Reconnect does not change the payload digest.

The Connector keeps raw Router frames in its private journal. `ExecutionResult` carries explicit `sourceEvidence` and a sanitized `ReportSummary`; public reports have no local path, inline base64 or arbitrary raw payload field. Generic operation data may be attached through an authorized JSON artifact. A Router `GetRun` observation cannot assert that the original full typed response was recovered. `host_handle` is supported for single operation/code calls; v3 sequence/compose still require an explicit selector mapping.

Validation:

```sh
npm run build -w @aimo/contracts
npm run test -w @aimo/contracts
npm run generate:check -w @aimo/contracts
```

The contract package and its canonical `protocol/` directory are new modules absent from the pre-existing GitNexus symbol index. This implementation did not edit existing C#, the Router wire schema, or the deployed TypeScript client. Runtime caller/target authorization and Windows execution acceptance remain application/Connector responsibilities and require their own integration evidence.
