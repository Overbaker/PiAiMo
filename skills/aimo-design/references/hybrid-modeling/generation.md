# Generation (`shape.generate`)

**Input:** text prompt, photograph or sketch reference, stated units and a scale assumption. **Output:** a neutral mesh asset (hash, units, frame, source identity) plus the provider task identity and pinned model version. **Depends on:** nothing; can be skipped entirely.

- If the user supplies an authorized mesh or model, skip generation: import it as the reference. That bypass is not a second generation implementation.
- Pin the provider model version in the module profile; never use "latest". A switched provider applies to later jobs only; an admitted job keeps its original identity.
- A generated mesh has no derivatives and no design history. It is a reference for later representation, never the editable result itself.
- Record the scale assumption. Without a dimension or reliable cue, report errors normalized to the reference diagonal and do not call inferred sizes measured.
- A sketch turned into an intermediate rendering keeps the sketch as the design evidence; details invented by the rendering are not requirements.
- A lost submission response is an unknown outcome. Query the recorded provider task; never resubmit a paid generation to "retry". A failed download recovers by query and download only.

Example: a hand sketch of a saddle roof on four supports. Record span and depth from the annotations, rise from the elevation, supports as protected points; the generated mesh is only the starting reference.

Stop when one neutral mesh with provenance exists, or report the provider as unavailable. Do not loop generation to chase similarity; representation and fitting do that work.
