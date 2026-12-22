# Selective mechanism references

This package is an independent implementation. No Hermes or OpenViking source, prompts,
tests, runtime or dependencies are vendored. The source audit lives in
`openspec/changes/aimo-experience-learning-loop/REFERENCE-AUDIT.md` with a 22-file hash manifest.

- Hermes Agent `2237be355906fbe6065ce1815711eee52b2d646e` (v2026.9.7, MIT): isolated
  background reviews, bounded auxiliary calls, deterministic curation and mutation history.
  We do not inherit the main-model fallback, daemon lifecycle or best-effort mutation audit.
- OpenViking `98f7dfe0e39333ee9d11f83c563d59fa3a3b6a71` (AGPL-3.0): immutable input
  boundaries, identity-aware consolidation, tiered recall and evidence lineage.
  We do not import its filesystem, retrieval service, prompts or training implementation.

The package's published file list excludes both reference checkouts. Future code reuse
requires a separate file-level provenance and license entry.
