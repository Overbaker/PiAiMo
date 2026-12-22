# Redirect: AiMo core workflow

The AiMo workflow is now part of the core system instructions. Follow those instructions and read the domain executor needed for the task. This name remains for one release.

Catalog operations default to codemode-only. In `codemode`, use `await aimo.operations.search(query, 20)` for typed declarations from the committed snapshot, then `await aimo.operations.call(operationId, target, args)` with a target binding returned by search. Keep its `catalogHash` and `exposureVersion`, pass operation parameters in `args.parameters`, and carry an explicit `expectedGeneration` or `afterReceipt` for writes. Use `aimo_execution` for receipts. `aimo_operations` appears only when deferred operations are configured and activates only those wrappers. Stale bindings fail with `catalog_reload_required`; after an explicit refresh, search again. Searching and calling never discover live capabilities.
