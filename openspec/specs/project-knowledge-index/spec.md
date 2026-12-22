# project-knowledge-index Specification

## Purpose

Provide project-scoped semantic retrieval and asynchronous indexing of authorized source artifacts, allowing assistants to use and curate knowledge while ordinary background jobs perform document processing and vector database work independently of model-agent execution.

## Requirements

### Requirement: Knowledge tools share project authorization
The parent and delegated children SHALL be able to search and read knowledge within their current authorized project and source scope. The service MUST derive storage scope from authenticated context rather than caller-provided database paths or collection expressions. Source reads and returned search results SHALL honor current permissions, including revocation after indexing.

#### Scenario: Child searches project knowledge
- **WHEN** an authorized child searches its project's knowledge
- **THEN** it receives source references, versions, locations and relevance results without database credentials

#### Scenario: Foreign or revoked source
- **WHEN** a task requests another project's source or a previously accessible source has been revoked
- **THEN** protected content is not returned even if corresponding vectors still exist

### Requirement: Indexing uses authorized sources and explicit policy
An indexing request SHALL refer to a persisted source artifact or derived artifact with provenance. Requests MUST be authorized by an explicit user action or an enabled project ingest policy; child requests additionally MUST fit their delegated source scope. Ordinary chat completion, unsuccessful candidates and model-generated assertions SHALL NOT automatically become trusted persistent knowledge. Generated summaries SHALL retain their derived status and source references.

#### Scenario: User adds a document
- **WHEN** the user requests indexing of an authorized supported source
- **THEN** the service persists an index job and returns a stable job identifier without waiting for embedding completion

#### Scenario: Child proposes a case summary
- **WHEN** a child produces a useful summary without permission to publish it as project knowledge
- **THEN** the summary remains a candidate artifact and is indexed only after an authorized policy or selection permits it

#### Scenario: Unsupported source extraction
- **WHEN** a PDF or image has no supported authorized text-extraction artifact
- **THEN** indexing reports unsupported extraction instead of pretending its contents were processed

### Requirement: Ordinary jobs execute vector processing
Document parsing, chunking, embedding and index writes SHALL execute as bounded ordinary background jobs, not additional LLM agents. These jobs SHALL NOT consume child-agent slots or block parent/child model event handling. Job progress and failure SHALL remain observable separately from design-task completion; optional indexing SHALL NOT block delivery of an otherwise complete design.

#### Scenario: Indexing overlaps model work
- **WHEN** a large document is being indexed while two child model requests run
- **THEN** model events and cancellation remain responsive and the index job does not reduce their agent-slot count

#### Scenario: Optional indexing fails
- **WHEN** a completed design's optional knowledge-index job fails
- **THEN** the job reports its failure without rewriting the design's verified execution outcome

### Requirement: Index writes are idempotent and versioned
The effective identity of an indexing operation SHALL include project, source version/hash, embedding profile and chunker version. Repeated requests or retries SHALL NOT create duplicate effective source versions. A new version SHALL become searchable only after its chunks are durably prepared and its manifest is published. Updating one source SHALL NOT delete other sources or require a destructive collection rebuild.

#### Scenario: Retry after lost acknowledgement
- **WHEN** vector writes succeeded but their acknowledgement was lost
- **THEN** retry verifies or idempotently writes the same chunks and publishes one effective source version

#### Scenario: Interrupted source update
- **WHEN** a newer source version is only partly indexed before failure
- **THEN** the prior published version remains usable and partial new chunks are not presented as a completed version

#### Scenario: Embedding model changes
- **WHEN** a different embedding model, revision or dimension is configured
- **THEN** a new index generation is built and incompatible vectors are not silently mixed

### Requirement: Retrieval distinguishes absence from missing capability
Search SHALL distinguish a healthy empty result from an unavailable backend, incomplete coverage and invalid input. Results SHALL retain source/version identity and meaningful similarity values without presenting similarity as authority or compliance confidence. Exact source or clause reads SHALL use structured source identity independently of semantic topK ranking.

#### Scenario: Backend unavailable
- **WHEN** the embedding model or vector backend cannot serve the query
- **THEN** the result reports unavailable and does not claim that no relevant knowledge exists

#### Scenario: Exact clause outside topK
- **WHEN** an exact clause exists in the authorized published source index but is not in the semantic result set
- **THEN** exact reading can still retrieve it by source identity

#### Scenario: Sample regulatory source
- **WHEN** an example source is retrieved
- **THEN** its sample or non-normative status remains visible and cannot be upgraded by a model-provided flag

### Requirement: Revocation and recovery preserve index truth
Deleting or revoking a source SHALL immediately suppress it from authorized search/read results before asynchronous vector cleanup. Interrupted ordinary indexing jobs SHALL recover through their recorded idempotent identity without new LLM calls or host execution. Service shutdown and restart SHALL preserve source manifests and job outcomes.

#### Scenario: Source removal during cleanup delay
- **WHEN** a source is removed but vector deletion is still pending
- **THEN** the source is already unavailable to retrieval and unrelated sources remain accessible

#### Scenario: Restart during indexing
- **WHEN** the knowledge worker restarts with an unfinished job
- **THEN** the job is reconciled or retried without generating agent prompts or replaying Rhino/Grasshopper operations
