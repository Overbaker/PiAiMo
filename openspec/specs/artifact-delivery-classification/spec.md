# artifact-delivery-classification Specification

## Purpose

Separate files used as execution evidence and intermediate working material from the files actually delivered to a user, while retaining immutable content and authorized access to the full task history.

## Requirements

### Requirement: Delivery selection is explicit and validated
The system SHALL retain all generated artifact references and separately persist the exact authorized deliverable references accepted by completion verification. Format alone SHALL NOT determine delivery. Failed verification SHALL NOT publish deliverables.

#### Scenario: Source code and images have different uses
- **WHEN** a task generates execution C#, diagnostic screenshots and a final image, and explicitly delivers only the final image
- **THEN** only the final image is a deliverable and the remaining files remain intermediate materials
- **AND** a later task explicitly delivering its source code can classify that code as a deliverable

#### Scenario: Cross-project or unavailable delivery
- **WHEN** completion references an unauthorized or unavailable artifact
- **THEN** verification fails without replacing delivery metadata or exposing the file

### Requirement: Process evidence stays outside delivery
System execution reports and conversation process records SHALL remain process evidence even when their references appear in a completion request. Uploaded references SHALL remain reference material. Legacy generated files with no delivery selection SHALL remain accessible without being assumed to be deliverables.

#### Scenario: Report JSON included in completion
- **WHEN** a completion request includes an execution report JSON along with a final output
- **THEN** the report remains evidence, the final output can be delivered, and both immutable files remain readable to authorized users

#### Scenario: Legacy file without classification
- **WHEN** an older run has generated files but no retained delivery selection
- **THEN** those files remain accessible as process material without guessing delivery from their extension
