# Progressive hybrid modeling

Use when a complex architectural form (curved roof, twisted or perforated envelope, repeated facade, terrain, interior or pavilion structure) should become editable step by step from a reference: text, photograph, sketch or an existing mesh. The goal is the requested edits and preserved relationships, not a mechanical-CAD reconstruction score.

The work is split into independent modules. Read only the one a task needs; combine them when a task spans several.

| Resource | Input → output | Use when |
| --- | --- | --- |
| `hybrid-modeling/generation` | text/image/sketch + scale assumption → neutral mesh with provenance | No usable 3D reference exists yet |
| `hybrid-modeling/decomposition` | mesh → named parts with lineage and boundaries | Parts must be edited, fitted or delegated separately |
| `hybrid-modeling/parameterization` | part + edit goal → representation with named parameters and domains | Choosing guides/sections, a patch, a control cage or a program |
| `hybrid-modeling/geometric-fitting` | representation + reference + fixed constraints → fitted continuous parameters | Continuous values should match a reference or a new edit target |
| `hybrid-modeling/program-fitting` | current program + measured diagnostics → discrete program change | Fitting saturates with error concentrated in one region |
| `hybrid-modeling/evaluation` | candidate + frozen profile → metrics, failures, unmet items | Deciding whether a candidate may replace the accepted part |
| `hybrid-modeling/integration` | accepted candidates → one assembly version, program and host realization | Combining parts, delivering native results and reviewing the whole model |

Rules that apply to every module:

- The original reference and every accepted version stay available. A failed or stale candidate never replaces the accepted part.
- Replace per part. A mesh detail may remain while a facade becomes a parameter program; the result must say which edits each part actually supports. A mesh copied into code as constants is not a parametric result.
- State what is observed and what is assumed (scale, hidden sides, invented details of an intermediate rendering).
- Module names such as `shape.fit.geometry` are module capabilities, not host operations. Discover host operations from the live catalog.
- Reading a method grants no tool. Worker tools, budgets and host authority come from the runtime.
- Computation success, independent evaluation, parent acceptance, host execution and the parent's own visual review are different evidence.

Stop when the requested edits and preserved regions pass the frozen profile, when no progress is made across rounds, or when the task budget ends; report the best verified result with its unmet items.
