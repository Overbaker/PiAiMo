# Editable modeling and focused repair

Choose the existing operation, Rhino geometry, Grasshopper definition or code lane according to the requested deliverable and observed capabilities. Preserve the user's language and parametric delivery choice. Build the major relationships first when they are unresolved; a narrowly specified detail can be handled directly.

Expose design variables the user is likely to adjust: bay spacing, setback, height, opening gradient or shading depth. Give them units and meaningful bounds. Coordinates needed only by an implementation are not automatically useful controls. Keep the model/parameter version associated with the actual generated result.

Before parallel implementation, establish the shared units, origin, input/output geometry and interface. Independent enclosure and shading modules can then be delegated. If one module depends on an unmade design decision or a missing regulatory value, resolve that input first. Keep a stable baseline and produce separate candidates rather than overwriting siblings.

For a local error, provide the exact baseline code, diagnostic and intended invariant. A repair should preserve public parameters and unaffected behavior unless changing them is justified. The harness's execution/effect record determines whether a host retry is safe; an error-code label alone does not. Report validation that was actually performed and label the rest not run.
