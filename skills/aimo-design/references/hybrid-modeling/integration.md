# Integration and delivery (`shape.realize`)

**Input:** evaluated candidates with baseline, read set, replaced parts and interface revisions. **Output:** one new accepted assembly version, a parameter program with bound dependency assets, a preview, an evaluation report and the host realization run by the parent. **Depends on:** evaluation of each candidate and of the combination.

- Parallel work: freeze inputs, part revisions, interfaces, intent and module profile per task, then hand ready independent tasks to workers in one batch. Tasks waiting on an unaccepted decomposition stay pending. Do not redo a task a worker holds.
- Accept conservatively: a candidate from an older baseline is stale; rebasing creates a new candidate that is checked again. Two candidates for the same part are alternatives, not a merge. Disjoint candidates from the same baseline may be combined after the combined seams and collisions pass.
- Realize through the existing parameter-program and execution path: the program carries the named parameters, domains and code-slot bindings to its dependency assets. Module jobs never write the host document; the parent executes, reconciles unknown effects under the harness rules and reads the current combined preview.
- Deliver per part what is editable, what remains mesh, its derivative level, the current errors and unmet items. A visually similar model is not "fully parametric" while a required edit is unsupported.
- Reopening and changing a declared parameter produces a child version with the same program and dependencies; protected points must stay within tolerance.

Example: roof and facade are fitted by two workers in parallel. Their combination leaves a 0.4 m gap at the eave seam; neither is accepted until a corrected roof closes it, then one assembly version is published with new combined evidence.

Stop when the accepted assembly, its program and the parent's own current preview review agree, or report the remaining gaps.
