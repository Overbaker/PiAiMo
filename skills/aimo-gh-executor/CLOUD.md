# Grasshopper execution in the cloud session


Use an observed Grasshopper target reference and its current source/scope-specific catalog. Document operations and component code have different target scopes. Inspect candidates with `aimo_inspect_target`, confirm the intended document and role through `aimo_working_set`, then select the appropriate returned `targetRef` with `aimo_discover`; a Rhino capability catalog is not evidence that GH capabilities are missing. The service validates each reference and freezes each execution independently. First select the confirmed GH document to discover its executable AiMoGH component references, then select the intended component reference. Partial or failed inventory does not mean the canvas is empty. ComponentScaffold is code generation, not component creation. Ask the user when the intended document or component is ambiguous; do not repeatedly ask when the existing working set already authorizes the operation.

Prefer document operations for graph inspection, component placement, wiring and document changes. Only use GhCode when code is required and the selected component advertises that lane. It is C# executed through SolveInstance(), not Python. Save complete code with `aimo_create_code` and execute its immutable reference. Inspect graph/data results and managed previews before completing.

<!-- include: Known limitation: third-party components and the active Rhino document -->
<!-- include: Script Contract -->
<!-- include: Testing in a separate definition first (optional) -->

## First save and previews

gh_save_document without a Path saves in place. A never-saved definition needs a save-as: the discovered gh_save_document@1.1.0 with Path=aimo-managed-output (an older plugin that still advertises gh_save_document_as@1.0.0 takes the same Path there). Execute it separately with managedOutput.name ending in .gh; Connector creates a new confined output file. Never invent a Windows path or overwrite an existing file. If ordinary save returned a verified first-save precondition, link the save-as repair to that execution. Keep independent preview inspection separate from save operations so a save failure does not suppress visual diagnosis. Generic failures without effect evidence still require reconciliation.

Deliver a definition by saving it in place with gh_save_document@1.1.0 (no Path) and completing with a gh_document deliverable for that targetRef. The .gh stays on the user's device and is never uploaded; use the managed save-as only for a never-saved definition or when the user asks for a separate copy.

## Controller composition


Use this skill for a custom code controller, not as a replacement for ordinary document operations. Select the observed composeAction with `aimo_discover`, then pass `kind: "compose"` and the exact currently declared action/spec to `aimo_execute`. Scaffolding and applying code are distinct operations; inspect the scaffold before applying a compatible spec. ComponentScaffold only generates code; it does not create a canvas component or return a component handle. Select the GH document with `aimo_discover` to obtain its current AiMoGH component references. When a new controller is needed, use the observed component creation operation explicitly, then rediscover that document. Select the intended current component selector reference before ComponentApply or GhCode. A handle reference cannot be silently converted for Composer/Sequence; rediscover and explicitly select the current selector. The service fixes the target and identifiers separately for each execution.

Keep tunable design values in input ports. Validate the actual output data, wires and preview after applying. A busy or replaced controller does not authorize choosing another target. Do not repeat an applied action to recover a missing artifact; use the original execution's reconciliation path.

## JSON Spec Contract

Field names are **canonical, single-spelling**. Unknown fields, duplicate keys and duplicate port
names are rejected — the old alias soup (`label` / `name` / `title` all meaning the same thing)
turned every typo into a silent default.

| Field | Required | Type | Purpose |
|-------|----------|------|---------|
| `displayLabel` | yes | string | Component display name |
| `summary` | yes | string | Component description |
| `using` | no | string[] | Extra using directives |
| `inputs` | no | port[] | Input ports |
| `outputs` | no | port[] | Output ports |
| `body` | for `apply` | string[] | Statements inserted into `SolveInstance()` |
| `wires` | no | wire[] | Wire additions, applied once during `ComponentApply` |

Port: `{ "name": string, "type": string, "access": "Item" | "List" | "Tree", "description": string }`
(`access` defaults to `Item`).

Wire: `{ "sourceInstanceId": string, "sourceOutput": string, "targetInstanceId": string, "targetInput": string }`
— use `"self"` for the controller component.

### Auto-Bound Variables

Each input port generates locals before `body` runs:

- Item input `BaseSurface` → `bool hasBaseSurface` + `Surface baseSurface`
- List input `Curves` → `bool hasCurves` + `Curve[] curves`
- Tree input `Panels` → `bool hasPanels` + `DataTree<Brep> panels`

Use the auto-bound names in `body`.

### Body Rules

- Use the GH I/O helpers from `aimo-gh-executor` (`GetItem<T>`, `SetList<T>`, …).
- Match the helper to the data shape: `SetItem` for one value, `SetList` for a collection, `SetTree` for a tree.
- Match RhinoCommon return types exactly (`Brep.CreateEdgeSurface()` returns `Brep`, not `Brep[]`).
- Prefer tunable values as GH inputs over hardcoding them in `body`.
