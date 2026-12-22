# Program fitting (`shape.fit.program`)

**Input:** the current candidate program (representation, sections, parameters) and measured diagnostics (objective, residual by region, failed checks). **Output:** one structured program change (for example add a cross-section, split a patch, add an opening) or an explicit stop. **Depends on:** geometric fitting diagnostics.

- The language model chooses structure and ranges; numeric solvers find continuous values. Do not ask a model to guess all control coordinates.
- Give the model only the current program and bounded measurements, not the binary mesh.
- A structural change creates a new topology revision, rebuilds correspondence and refits. Earlier versions stay unchanged; their derivatives do not transfer.
- The model profile (provider and model) is fixed per job and the observed model identity must match it; malformed output is a structured failure, not something to repair by guessing.
- A program that only replays a fixed vertex array adds no design control and does not satisfy an edit requirement.

Example: a quadratic long section of a market-hall roof saturates with residual concentrated mid-span. The program change "add one section" elevates the degree (same surface), a refit then reaches tolerance; the quadratic version remains in history.

Stop when the program change no longer reduces the evaluated error, when the adviser stops, or when model attempts or time budget end. Model attempts are counted separately from solver work and host edits; they do not reset visual or recovery budgets.
