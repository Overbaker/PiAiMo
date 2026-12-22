# rhino-scene-investigation Specification

## Purpose
Provide bounded Rhino investigation summaries with observed selectors, source identity and explicit coverage limits.

## Requirements

### Requirement: A composed investigation returns decision-ready evidence
The system SHALL accept a bounded set of supported investigation sections and accepted observed selectors for an authorized Rhino target in one model-facing request. Query.Page SHALL be rejected; omitted host details require a new focused query rather than an immutable pagination continuation. The response SHALL include document units and tolerance when available, query summaries, source identity, section-level coverage, evidence references and unresolved information. The caller SHALL NOT need a separate artifact read solely to obtain a bounded successful summary.

#### Scenario: Known source and target selectors
- **WHEN** the caller requests layer, object and material summaries for known source and target selectors within the request budget
- **THEN** one tool result contains those summaries and their provenance without code-registration or artifact-reference forwarding calls

#### Scenario: Semantic selection is not yet known
- **WHEN** the requested building area has no established object selectors
- **THEN** the system returns supported inventory facts and the unresolved selection rather than claiming that a layer name or spatial guess proves semantic coverage
