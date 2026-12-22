# Evaluation (`shape.evaluate`)

**Input:** a candidate, the reference and edit intent, and a frozen evaluation profile. **Output:** metrics with thresholds, gating failures and unmet items, bound to the profile hash. **Depends on:** a candidate; an independent evaluator, never the generator's or fitter's own success report.

- Freeze the profile before running: units, reference and intent revisions, sampling, silhouette axis, openings, dimensions, anchors, sections and thresholds. Changing a threshold makes a new profile version; earlier failed evidence stays failed.
- Every declared check gates on its own. A low average distance never hides a closed opening, a moved support or a wrong dimension.
- Defaults for a first engineering round (a test design, not an industry standard): surface distance P95 ≤ 1 % of the reference diagonal, silhouette IoU ≥ 0.90, protected-region P95 drift ≤ 0.2 % of the diagonal, edit targets within 1 %, openings essentially empty.
- Open shells use surface, boundary and section measures. Volume IoU only applies to valid closed solids; otherwise report it as not applicable.
- Distinguish intentional interpenetration and intended union from erroneous self-intersection.
- Local edits: check the new target in the edit region and the preserved positions everywhere else, plus shared interfaces.

Example: a facade whose windows were smoothed closed has a small mean error but fails every opening check; the previous accepted facade remains active.

Stop after one evaluation per candidate and profile. Evaluation informs acceptance; the parent still reviews the combined host preview.
