# Geometric fitting (`shape.fit.geometry`)

**Input:** a representation with continuous parameters, reference samples (mesh asset, sections, anchors), fixed constraints, an intent revision. **Output:** fitted parameters, initial/final objective, iterations, stop reason and derivative domain. **Depends on:** parameterization; a frozen evaluation profile.

- Run numeric work as an isolated module job. It needs no model turns while it runs and never writes the host document per iteration.
- Correspondence (which surface parameter matches which reference point) is piecewise constant: rebuild it, refit with it fixed, repeat while the objective improves. Record the correspondence revision.
- A new edit supersedes reference data inside its edit region: drop those reference samples, add the new targets, fix protected points as hard constraints. Otherwise the optimizer fits the edit back to the original mesh.
- Use explicit constraints for known dimensions, supports and forbidden zones rather than weights alone.
- Two backends (ordinary bounded search, analytic-gradient descent) share one contract; select by profile, compare results under the same evaluation.

Example: an existing survey mesh of a roof is split into parts; the roof part is fitted with a 2×2 Bézier patch in plan correspondence. The supports stay fixed; the fitted rise becomes the editable parameter.

Stop on tolerance reached, no improvement across the configured rounds, or the compute/iteration budget. Report the best verified parameters and what remains unmet; a saturated fit with concentrated error is a signal for program fitting, not for more iterations.
