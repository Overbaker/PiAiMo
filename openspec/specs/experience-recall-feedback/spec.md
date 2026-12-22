# experience-recall-feedback Specification

## Purpose
Make published experiences useful in later tasks through scoped, layered retrieval and exact evidence access, while treating vector indexes as replaceable projections and measuring actual adoption and task outcomes independently of collection growth.

## Requirements

### Requirement: Indexes are replaceable versioned projections
Experience content and revision metadata SHALL remain authoritative outside the vector backend. Index writes SHALL be idempotent by scope, content revision and embedding configuration and SHALL activate only a fully prepared authorized version. Backend replacement or rebuilding SHALL NOT require rewriting the experience domain contract. Ordinary index jobs SHALL remain separate from model review jobs.

#### Scenario: Index acknowledgement lost
- **WHEN** a completed vector write is retried after acknowledgement loss
- **THEN** reconciliation produces one effective searchable revision without repeating the model review

#### Scenario: Delayed old generation
- **WHEN** an older index job completes after a newer memory revision or revocation
- **THEN** the old completion cannot restore the superseded memory to current search results

#### Scenario: Embedding configuration changes
- **WHEN** the embedding model, revision or dimension changes
- **THEN** the new projection is prepared separately and incompatible vectors are not silently mixed

### Requirement: Recall is scoped and layered
Recall SHALL apply current scope authorization, published lifecycle state and environment compatibility, returning stable memory revisions and provenance. Clients SHALL be able to load abstract, overview and exact detail independently with observable context budgets. Candidate content SHALL be available only through an explicitly authorized management or candidate query. Retrieved experience SHALL NOT override the user's current instruction or grant tool permissions.

#### Scenario: Code reuse
- **WHEN** a later task retrieves a compatible verified code case
- **THEN** it can read the exact code and evidence version after selecting the compact result, without loading every historical transcript

#### Scenario: Preference changed
- **WHEN** current user instructions conflict with a recalled preference
- **THEN** the client follows the current instruction and can record the correction against that preference revision

#### Scenario: Access revoked between search and read
- **WHEN** access changes after a search result is returned
- **THEN** the subsequent detail read rechecks authorization and rejects revoked content

### Requirement: Search reports coverage and backend limits
The retrieval surface SHALL support exact identity and keyword access as well as semantic candidates. It SHALL distinguish healthy empty results, incomplete coverage, pending indexing and unavailable or degraded backends. Similarity values SHALL NOT be presented as correctness or verification confidence. Exact reads SHALL not depend on semantic topK inclusion.

#### Scenario: Vector backend unavailable
- **WHEN** semantic retrieval is unavailable but permitted keyword data is available
- **THEN** the result can include keyword matches with explicit degraded status rather than claiming complete semantic coverage

#### Scenario: New content awaiting indexing
- **WHEN** a current published revision is not yet indexed and older vectors are returned
- **THEN** stale revision results are excluded, exact current reads remain possible, and incomplete index coverage is visible

### Requirement: Feedback identifies actual use and outcome
Feedback SHALL identify the retrieval, exact memory revision, consuming task lineage, usage stage and supporting outcome evidence. Retrieved, read, used and successful SHALL remain distinct. Retries and repeated feedback SHALL not inflate independent successes. Outcomes for an older memory revision SHALL not silently count as verification of a changed revision.

#### Scenario: Retrieved but ignored
- **WHEN** a memory is retrieved but the task never adopts it
- **THEN** it records exposure without increasing adoption or successful reuse counts

#### Scenario: Reuse corrected
- **WHEN** adopted advice fails and a verified correction is supplied
- **THEN** the failure and correction attach to the consumed revision and can trigger a new candidate without erasing the earlier failure

### Requirement: Users can manage learned experience
Authorized users SHALL be able to inspect candidate and published memories, provenance, revision diffs, job and index states, usage and costs. They SHALL be able to publish or reject candidates, pin, archive, restore, roll back, and configure scoped learning and maintenance policies. Commands SHALL provide idempotent, revision-aware receipts and SHALL NOT require direct database access.

#### Scenario: Correct a published lesson
- **WHEN** a user submits a correction against the displayed revision
- **THEN** the system records a new version or reports a revision conflict and exposes the resulting publication and indexing states

### Requirement: Learning benefit is tested across sessions
Acceptance SHALL include a real configured review model, a real configured vector backend, independent runtime operation, and host integration after the original task has completed. Evaluation SHALL compare frozen-memory and no-memory runs on held-out tasks with fixed model/tool versions and report execution success, corrections, latency, foreground and learning costs, invalid recall and incorrect promotion. Source tasks SHALL NOT be reused as independent held-out tasks.

#### Scenario: End-to-end memory reuse
- **WHEN** a source task yields a verified case and an independent later task uses it
- **THEN** review, publication, indexing, recall, adoption and outcome can be traced through stable identifiers and real backend receipts

#### Scenario: Missing real model or database
- **WHEN** only deterministic fixtures are available
- **THEN** unit validation can pass but real-model and real-index acceptance remains explicitly incomplete
