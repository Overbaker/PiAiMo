# Parameterization (`shape.parameterize`)

**Input:** a part, the edits the user wants, boundary conditions. **Output:** a representation version with named parameters (unit, bounds), fixed constraints, evaluator identity, topology revision and the derivative level it really supports. **Depends on:** decomposition for multi-part models.

Choose the lightest representation that makes the requested edits possible:

- Rule-based members (bays, stairs, columns): write them directly as a program; no mesh fitting needed.
- Guide curves + sections: ruled roofs, facades, twisted ribbons. Parameters such as span, rise, twist and window width.
- Fixed-topology Bézier/B-spline patch: free-form roofs and shells; analytic derivatives with respect to control values.
- Control cage / SubD, NURBS, implicit fields: only when the backend actually provides them.

Parameters are design variables with meaning and domains (rise 0.5–8 m), not every coordinate. A value outside its domain is refused or turned into a separately identified representation-change proposal; never clamp silently.

Derivative levels: analytic, autodiff, finite difference, none. Finite differences may be used but never labelled analytic. Derivatives hold only for the stated topology, correspondence and objective revisions; adding an opening, splitting a patch or changing correspondence invalidates them.

Details that cannot yet be parameterized may remain mesh residuals bound to surface (u,v) or cage coordinates. If a binding cannot follow a surface edit, report the detail as needing rebinding.

Example: "raise the entrance, keep the far supports". Edit region = entrance band; target = new entrance height; protected = the far support points; parameter domain = entrance height 0–3 m.

Stop when every required edit has a named, bounded parameter or the part is reported as not yet editable.
