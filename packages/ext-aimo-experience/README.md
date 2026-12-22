# AiMo experience Durable extension

Pinned package `@aimo/ext-aimo-experience@0.1.0`, selected as `aimo-experience` after `aimo-core`. Installed definitions do not expose tools or run recall/capture for core-only conversations. The factory takes only HostApi ports; cloud stores retain authorization, provenance, revocation and tombstones. Conversation documents store references and capture receipts, with fresh authorization on every content read. Forks start with empty feature state.

Tool `aimo_experience` supports recall, current entry reads and manual capture from a finished run in the same conversation. A conversation-owned background observer records recall evidence, waits for terminal run facts, then prefers the configured Pi-native workerDeepSeekFlash role through TaskRuntime.models (workerFast remains the fallback for older installations without that role). Capture disables thinking and caps output at 1200 tokens. Cloud binds the same model selection after Durable authentication validation, so the library response reports the actual capture capability without a legacy Pi factory. Captures reuse store receipts across replay; pending receipts keep the observer live. Automatic recall reads the store on each prompt preparation. AIMO_EXPERIENCE_AUTO=0 disables automatic capture and recall while manual writes and browsing remain available.

`deploy/workbench/extensions.example.json` installs both optional packages and keeps `defaultProfile` at core. Gate records use the existing ExtensionGateStore and must match core version, runtime pins, fixture set and model configuration. Project, fork and conversation selections use the same approved records. Adding records for a custom profile requires restart; a validated default-profile SIGHUP reload can select a newly approved default.

The production factory supplies current service model roles to the observer so older conversation snapshots also use the configured Flash model. Each capture memoizes its selection for replay; parent and worker model snapshots remain unchanged.

Run the bounded acceptance and produce reviewable gate records with:

```sh
node apps/cloud/scripts/gate-memory-extensions.mjs gate-inputs.json gate-output
```

The input is a GateInputs object with `coreVersion: "0.1.0"`, Pi pins `1.1.0`, `fixtureSet: "phase2-memory-v1"`, and `configuration` equal to the service model configuration. The gate generator attests local fixtures, not deployment or live-model quality. No records are copied into production automatically.
