# experience-memory-lifecycle Specification

## Purpose
Manage reusable experiences as scoped, versioned and evidence-backed content, allowing controlled automatic learning while preserving the distinction between model suggestions, verified outcomes, published knowledge and executable instructions.

## Requirements

### Requirement: Typed memories preserve evidence and scope
Memories SHALL identify their scope, kind, identity, revision, applicable environment, limitations and exact source references. The component SHALL support preferences, cases, procedures and improvement candidates. Code and visual artifacts SHALL remain exact versioned references. Execution, saving, visual review and user acceptance SHALL be represented separately from content and index publication status.

#### Scenario: Generated code without execution
- **WHEN** a review finds plausible generated code but no matching execution evidence
- **THEN** it can create a candidate with unknown execution status and cannot label it a verified successful case

#### Scenario: Failure retained as a lesson
- **WHEN** a source contains a verified failed attempt and its cause
- **THEN** a retained negative case clearly carries failure and applicability information and is not advertised as a successful implementation

### Requirement: Publication uses a versioned policy
The service SHALL validate evidence existence, source identity, content hashes, current permissions and policy revision before promotion. Enabled project policy SHALL allow qualifying memories to publish automatically without per-item interaction. Default recall SHALL exclude candidates. Model confidence or repeated summaries of the same evidence SHALL NOT substitute for independent confirmation.

Entries captured automatically into an experience library (see "Experience is captured automatically at run completion") SHALL carry an evidence level: `verified` when the entry qualifies under the evidence criteria (a passing execution or visual observation from a trusted source record), `observed` otherwise. An `observed` entry MAY be published to its library and recalled, but every recall text and every interface presentation SHALL mark it as unverified, it SHALL NOT be described as a verified successful case, and no automatic path SHALL raise it to `verified` without a new revision that carries passing evidence.

#### Scenario: Qualified case under automatic policy
- **WHEN** a scoped case satisfies the project's evidence criteria and automatic publication is enabled
- **THEN** it is published with the policy decision and provenance recorded without requesting another per-item approval

#### Scenario: Missing visual acceptance
- **WHEN** a visual design task has successful script execution but no matching visual acceptance
- **THEN** it is not automatically promoted as a visually verified successful design

#### Scenario: Repeated evidence
- **WHEN** two summaries derive from the same originating task and artifacts
- **THEN** they count as one evidence lineage when considering a generalized procedure

#### Scenario: Observed entry from a text-only run
- **WHEN** a run finishes without any host execution or visual review and the capture gate extracts an entry from it
- **THEN** the entry is published with evidence level `observed`, its recall text says it is unverified, and it never claims a verified result

### Requirement: Similarity does not establish identity
Deduplication and merging SHALL respect scope, subject, kind, environment and semantic identity. Similarity search SHALL only propose candidates for comparison. Conflicting facts SHALL remain explicit until supported resolution exists. A merge proposal SHALL account for the retained substantive facts and their provenance; uncertain identity or unexplained fact loss SHALL prevent automatic merge.

#### Scenario: Similar preferences from different people
- **WHEN** semantically similar preferences belong to different subjects
- **THEN** they remain separate and neither changes the other's personal profile

#### Scenario: Incompatible versions
- **WHEN** similar procedures require incompatible API versions or document units
- **THEN** they are not merged into an unconditional procedure

#### Scenario: Concurrent revision
- **WHEN** another writer changes a target after a merge proposal was created
- **THEN** the stale proposal is rejected or recomputed against the current revision without overwriting newer content

### Requirement: Changes are auditable and reversible
Content changes, promotions, rejections, merges and lifecycle actions SHALL record actor, reason, input versions and effective output versions durably. Rollback SHALL create a new revision subject to current authorization, rather than erasing history or reinstating deleted sources. A failed content or audit transaction SHALL NOT expose a partially applied semantic merge.

#### Scenario: Undo a mistaken merge
- **WHEN** an authorized user rolls back a merge whose sources remain accessible
- **THEN** the prior content is restored through new revisions, index updates are scheduled, and both the merge and rollback remain inspectable

#### Scenario: Audit persistence fails
- **WHEN** the store cannot durably record a content mutation and its audit entry
- **THEN** the mutation is not committed as effective knowledge

### Requirement: Maintenance is bounded and recoverable
Maintenance SHALL distinguish retrieval exposure, content reading, actual adoption and observed outcomes. Configured inactivity policies SHALL support stale and archived states, a grace period and pinned records. Deterministic maintenance SHALL not require model calls. Model consolidation SHALL be separately enabled and budgeted. Dry-run SHALL leave effective content and the next real maintenance schedule unchanged. Automatic maintenance SHALL NOT physically delete content.

#### Scenario: Frequently surfaced but never used
- **WHEN** a memory is often retrieved but never adopted
- **THEN** retrieval exposure alone does not make it a proven useful memory or indefinitely reset its adoption-based retention timer

#### Scenario: Pinned memory
- **WHEN** a pinned authorized memory reaches the normal archival age
- **THEN** automatic maintenance preserves it while continuing to enforce source revocation

#### Scenario: Consolidation disabled
- **WHEN** scheduled maintenance runs with consolidation disabled
- **THEN** it performs only deterministic eligible transitions and records no model invocation

### Requirement: Revocation reaches derived content
Source revocation or deletion SHALL suppress all dependent accessible content, including summaries, overviews, bodies, cached recall and vector results, before physical index cleanup. A merged memory SHALL NOT remain accessible merely because one of several sources is still permitted. Recovery, pinning, restoration and backup rollback SHALL NOT bypass tombstones or current authorization.

#### Scenario: Source revoked after merge
- **WHEN** one source of a published merged memory is revoked
- **THEN** that memory is suppressed until a new revision is validated using only currently authorized supporting evidence

#### Scenario: Restore after deletion
- **WHEN** an old archive or backup contains content whose source is now deleted
- **THEN** restoration does not make that content available and configured deletion retention still applies

### Requirement: Learning proposals do not rewrite standing instructions
Automatic procedures SHALL be published as scoped experience data. Exporting them as executable skills SHALL be an explicit versioned action with a reviewable package and diff. Improvement candidates SHALL describe evidence, a hypothesis and a proposed evaluation without automatically changing product code, standing agent instructions, or OpenSpec artifacts.

#### Scenario: Useful optimization detected
- **WHEN** review identifies a recurring tool failure with a plausible implementation improvement
- **THEN** it records an improvement candidate and verification proposal without editing the codebase

### Requirement: Experience is captured automatically at run completion
When a run reaches its terminal phase, the service SHALL consult a fast-tier capture gate (`experience_capture`) once per run with bounded run facts (intent, completion summary, outcome, execution summaries, artifact names, host facts, worker purposes; never transcripts, tool output or images) and SHALL store the returned entries (what was asked, what worked, what failed, reusable parameters or methods, host facts) as memories whose source references name the run and its artifacts. Because nothing waits for it, the gate SHALL have its own generous timeout (45 s by default, configurable), SHALL request the lowest reasoning level the fast-tier model accepts, and its fallback SHALL be "capture nothing"; a late, missing, malformed or low-confidence answer SHALL capture nothing and SHALL be recorded as a fallback with a reason. Capture SHALL run after the run's terminal state is durably committed and SHALL NOT block, delay, fail or change the run. The gate output SHALL be validated against a fixed contract (bounded keys, kinds, lengths, at most six entries) before any entry is stored. Capture SHALL be idempotent per run: once a run is captured (or skipped, or the model itself answered with nothing usable), replays, restarts and repeated terminal writes SHALL NOT consult the gate again or create additional entries. A fallback that says nothing about the run (the gate was late, failed or was aborted by shutdown) SHALL allow exactly one more consultation for the same run facts, either on the next terminal write or from a bounded, sequential start-up backfill of recent fallbacks; service shutdown SHALL abort in-flight consultations, discard their late answers and wait for them only for a bounded time. A manual "write experience" request from a task card SHALL be the only other way to create an entry; it SHALL build a deterministic entry from the run facts without a model call and SHALL be idempotent for the same run.

#### Scenario: Run finishes and the gate answers
- **WHEN** a run finishes and the capture gate returns two valid entries within the timeout
- **THEN** both are stored with source references to that run, the run's terminal event is unchanged, and the capture receipt names the gate latency and the entry identities

#### Scenario: Gate unavailable or late
- **WHEN** the capture gate has no configured fast model, throws, or answers after its timeout
- **THEN** nothing is captured, the receipt records the fallback reason, and the run's outcome and timing are unaffected

#### Scenario: Replay after restart
- **WHEN** the service restarts and the same terminal run is saved again
- **THEN** the gate is not consulted again and no second entry set exists for that run

#### Scenario: Transient fallback is retried once
- **WHEN** a finished run's capture fell back because the gate timed out, and the service later starts its backfill or saves the run again
- **THEN** the gate is consulted once more for the same run facts; a successful answer stores the entries, and a second transient fallback is final for those facts

#### Scenario: Manual write from a task card
- **WHEN** the user writes experience from a finished task card with a note
- **THEN** one entry is created from the run facts and the note without a model call, and a second write for the same run returns the same entry

### Requirement: Automatic digest supersedes and never deletes
Captured entries SHALL enter the existing memory lifecycle. An entry whose content hash equals an existing entry SHALL be the same entry. A new entry with the same identity, kind and environment as an available entry SHALL supersede it: the older entry SHALL move to `superseded` with its revisions and ledger retained, and the newer entry SHALL be the one published. Automatic digesting SHALL NOT physically delete any entry. A library digest SHALL be the bounded, recency-ordered set of the library's published and stale entries; it SHALL NOT be a separately stored summary that can drift from the entries.

#### Scenario: Same identity captured again
- **WHEN** a later run produces an entry with the identity of a published entry and different content
- **THEN** the earlier entry becomes `superseded`, remains readable with its revisions, and the library lists only the newer one as published

#### Scenario: Identical content captured again
- **WHEN** a later run produces an entry whose content hash equals a published entry
- **THEN** no new entry is created and the existing entry is reported

### Requirement: Relevant experience is recalled automatically with evidence
Before a new run's first model prompt and before each worker delegation, the service SHALL recall available entries from the run's project library and the account's shared library, ranked by project match, task text similarity and recency, and SHALL inject them into the run context and the worker task context clearly marked as recalled experience that is reference data and never instructions. Recall SHALL be bounded by a fixed byte budget (`AIMO_EXPERIENCE_RECALL_BYTES`, default 6000, at most 32000) and at most eight entries; the injected text SHALL NOT exceed the budget plus a fixed preamble. The run SHALL record which entries it recalled (identity, revision, library, evidence level, bytes) as `experienceRecall` evidence readable through the run projection, and each recalled entry SHALL record the runs it was recalled in. A recall failure SHALL be equivalent to no recall. Recall SHALL be switchable per project library, for the shared library and globally; a disabled library SHALL neither recall nor capture.

#### Scenario: Second run in the same project
- **WHEN** a project library holds a published entry and a new run starts with a related intent
- **THEN** the run context contains the marked recalled block with that entry, `experienceRecall` lists its identity and revision, and the entry detail shows that run under "recalled in"

#### Scenario: Budget reached
- **WHEN** the ranked candidates exceed the byte budget
- **THEN** lower-ranked entries are omitted, the injected text stays within the budget plus preamble, and the evidence lists only the injected entries

#### Scenario: Library disabled
- **WHEN** the user disables a project library and starts a run in that project
- **THEN** no entry from that library is injected and `experienceRecall` lists none of them

### Requirement: Libraries are scoped per project with an account-level shared library
Each project SHALL have its own experience library. The account SHALL have one shared library that receives entries the capture gate marks as general with high confidence; such entries SHALL record their origin project. The shared library SHALL be visible to the user and SHALL be switchable off; when off it SHALL neither recall nor receive entries. Library and entry management SHALL be available only through the published experience routes and SHALL NOT require direct database access.

#### Scenario: General entry routed to the shared library
- **WHEN** the gate marks an entry as general with confidence at least 0.8
- **THEN** the entry is stored in the shared library with its origin project recorded and is recallable from other projects while the shared library is enabled

#### Scenario: Shared library switched off
- **WHEN** the user disables the shared library
- **THEN** new runs recall nothing from it and new general entries are kept in their origin project library instead

### Requirement: Captured experience never contains secrets
Run facts SHALL be redacted for credential patterns before they reach the capture gate, and any returned entry whose text matches a credential pattern SHALL be rejected and counted in the capture receipt. Recall text SHALL be built only from stored entry fields and SHALL grant no tool permissions.

#### Scenario: Gate returns a secret
- **WHEN** an entry returned by the gate contains a bearer token or an API key pattern
- **THEN** that entry is not stored, the receipt counts one rejected entry, and the remaining valid entries are stored
