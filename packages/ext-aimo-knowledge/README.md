# AiMo knowledge Durable extension

Pinned package `@aimo/ext-aimo-knowledge@0.1.0`, selected as `aimo-knowledge` after `aimo-core`. Installed definitions do not expose tools or run recall/capture for core-only conversations. The factory takes only HostApi ports; cloud stores retain authorization, provenance, revocation and tombstones. Conversation documents store references and capture receipts, with fresh authorization on every content read. Forks start with empty feature state.

Tool `aimo_knowledge` supports search, exact source reads, index status and delegated enqueue. Enqueue keeps the project ingest policy, active-run fence and frozen artifact delegation checks. Background indexing remains in ProjectKnowledge; no model agent performs vector writes.

`deploy/workbench/extensions.example.json` installs both optional packages and keeps `defaultProfile` at core. Gate records use the existing ExtensionGateStore and must match core version, runtime pins, fixture set and model configuration. Project, fork and conversation selections use the same approved records. Adding records for a custom profile requires restart; a validated default-profile SIGHUP reload can select a newly approved default.

Run the bounded acceptance and produce reviewable gate records with:

```sh
node apps/cloud/scripts/gate-memory-extensions.mjs gate-inputs.json gate-output
```

The input is a GateInputs object with `coreVersion: "0.1.0"`, Pi pins `1.1.0`, `fixtureSet: "phase2-memory-v1"`, and `configuration` equal to the service model configuration. The gate generator attests local fixtures, not deployment or live-model quality. No records are copied into production automatically.
