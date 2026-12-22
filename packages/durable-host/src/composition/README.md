Composition is the server-side boundary for Pi extension selections. It leaves the existing bootstrap unchanged. Open an `ExtensionSettingsFile` with an injected config path, gate directory, benchmark inputs and trusted package loader, then pass its `registry.reader` to `Harness.open`. The loader must verify the installed package version and return its actual extension object and manifest; the settings loader checks that manifest against the exact configured pin.

The settings JSON shape is:

```json
{
  "installed": [
    {
      "package": "@aimo/ext-aimo-core",
      "version": "1.0.0",
      "manifest": { "name": "aimo-core", "version": "1.0.0", "order": 0 }
    }
  ],
  "defaultProfile": ["aimo-core"]
}
```

The service supplies `process.env.AIMO_EXTENSIONS_CONFIG ?? '/etc/aimo/extensions.json'` and `/etc/aimo/extension-gates` as paths. No module reads these paths implicitly. `bindSighup(process, reportError)` returns a disposer; `reloadDefaultProfile()` also supports explicit reload. Reload is serialized and publishes only a validated default profile. A changed installed package set or manifest requires restart; a failed reload preserves the last profile. Optional project selections need no default-enablement gate.

Use `ConversationComposition(settings.registry, () => settings.defaultProfile)` for creation and changes. Creation passes exact resolved objects in `createConversation({ agent: { extensions } })`, including when the caller supplies a project profile. A project profile update affects future calls to `create` only. Project profile persistence, administrator authorization, HTTP endpoints and `formalSpecs` belong to the cloud integration. Those callers must validate profiles with `registry.resolve` before storing them.

Conversation changes use Pi's exported `configure(tx, id, { extensions })`, the implementation behind `conversation.configure`, in the same commit as the revision check and pending-call scans. This prevents calls or concurrent profile changes from entering between validation and publication. Revisions are durable in `aimo.extension-profile` and fork with the agent's historical selection. Pending extension-owned background tasks can finish after deselection; pending/running tool calls prevent deselection. Recovery scans resolve `pi.tool` inputs through their assistant entry and call ID and fail closed if a live task cannot be resolved.

`ExtensionRegistry.replace` uses `harness.inspect()` to guard upgrades and preserves the registry position. A final task scan and registry publication share the Harness commit line, preventing new admissions between the check and installation. Reloads and registry changes also share a queue, preventing a reload validated against the old version from publishing after an upgrade. With pending work an upgrade requires `continues` for the previous installed version, retained tools and task names, and compatible task/document versions or migrations. Pi does not expose document definitions on `Extension`, so packages supply their document tokens alongside it as `InstalledExtension.documents`. Packages with documents must list all of them. `uninstall` refuses core removal and extensions with pending work; the settings-backed registry also refuses removing a default-profile entry. Package set additions require restart.

Gate records are `<name>-<version>.json` with `name`, `version`, SHA-256 `hashes` for the core version, runtime pins, fixture set and configuration, and `results`: `safetyViolations`, `deliveryPassed`, `parityPassed`, `everyTaskUsesFeature` and `medianRatios` (`parentTurns`, `outputTokens`, `deliveryTime`). Hashes use sorted-key JSON. Default enablement requires zero violations, passing delivery/parity and ratios at most 1.05; the all-feature case omits the ratios. Gate validity is checked on startup, reload and registry replacement, including when the core version changes. The benchmark runner supplies results; this module does not run benchmarks.

`startExtensionSettings` opens the configured file (`path`, otherwise `AIMO_EXTENSIONS_CONFIG`, otherwise `/etc/aimo/extensions.json`) and attaches the SIGHUP handler. Supply the trusted loader, gate inputs, gate store and error reporter. Its `close` detaches the signal handler. No configuration or model credentials are read at module import time.

Top-level `exposure: { "version": 1, "deferred": ["host/Grasshopper/GhDocument/<name>@<version>"] }`
opts catalog operations into deferred presentation. Omitted exposure or an empty
list leaves all catalog operations codemode-only. The settings loader validates
the version and ids and forwards exposure only to the core factory; profile
selection and gate-record checks remain the same. SIGHUP rejects exposure changes
and preserves the current profile; change the exposure version and restart to
install a new projection. Deferred wrappers start hidden and `aimo_operations`
activates registered names through `control.addTools`. Startup adopts existing
tool filters without exposing unactivated wrappers and retains prior activations.

`ConversationAdmission` adapts a Harness and `ConversationComposition` to the cloud's composition port. Its required `initialize(input)` callback must return the runtime owner's transaction initializer: commit the supplied identity, snapshot, prompt context (including `formalSpecs`), initial scope and status in that creating transaction. Creation never submits a model request. Native forks inherit committed transcript entries and the selected profile; the initializer replaces their identity and snapshot, and their profile revision starts at zero. Frozen legacy handoffs append only a passive reset entry carrying the frozen note. Numeric Pi conversation IDs are mapped to string IDs at the port boundary.

The cloud integration is in `apps/cloud/src/durable/`. `HttpOptions.durable` accepts `DurableHttpPorts`: the admission adapter, `HostApi.snapshot.build`, the bound snapshot refresh function, and the runtime owner's start/stop/read/answer/cancel operations. Pass the project-to-tenant resolver when tenant identity differs from project identity. Missing ports fail closed with a capability error. HTTP projections join `durable_conversations` to the existing conversation record; the record and `store.ts` are unchanged. Initial project defaults stay `legacy-0.85` until the cutover barrier sets `durable-1`.

`RuntimeCutover.run(actor, projectId, { dryRun: true })` reports the captured conversation and run IDs without modifying the database or invoking any runtime ports. An applied barrier persists its progress and can resume after interruption. Its runtime owner must supply `abortLegacyRun(runId, 'runtime cutover')`, which aborts the model loop and persists its stopped state so legacy startup recovery cannot restart it, without cancelling admitted executions, and `closeLegacyQuestions(conversationId, 'frozen')`. The existing legacy `service.cancel` must not implement this port because it also cancels executions. Pre-existing Durable conversations also have their parent generation stopped before freezing. Results from those admitted executions continue through the existing ledger projection. Explicitly labeled legacy conversations created after the captured barrier remain executable and are excluded from that freeze. Rollback changes only the default for future creation and never thaws old conversations.

For an unbuilt disposable checkout, `node apps/cloud/test/durable-validate.mjs` typechecks cloud sources with source aliases, emitting the hybrid package's declarations under the cloud test directory and removing them afterwards. `TSX_TSCONFIG_PATH=apps/cloud/test/durable-runtime-validation.tsconfig.json` enables those source aliases for cloud tests. The optional `--import ./apps/cloud/test/durable-offline-guard.mjs` refuses external requests, dotnet and reads of protected service configuration. The two real code-package compiler tests and the live Tripo tests are excluded from the offline regression command.
