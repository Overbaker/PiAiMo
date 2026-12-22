# experience-learning-module Specification

## Purpose
Provide a host-independent experience learning component that consumes authorized conversation evidence, performs bounded asynchronous reviews, and durably resumes its work without controlling the lifecycle or outcome of the originating user task.

## Requirements

### Requirement: Independent module contract
The learning component SHALL expose versioned event, source, model, persistence and index contracts and SHALL run with supplied adapters without requiring the AiMo Cloud application, an interactive agent session, or a Rhino/Grasshopper host. Unsupported protocol versions, oversized messages and invalid payloads SHALL produce explicit errors. Disabling or removing learning SHALL preserve normal host task execution.

#### Scenario: Standalone learning
- **WHEN** a standalone client supplies authorized transcript fixtures, model and storage adapters
- **THEN** it can complete review, publication, recall and feedback without starting AiMo Cloud or a design host

#### Scenario: Optional module unavailable
- **WHEN** the learning process is unavailable while a design task finishes
- **THEN** the design result remains unchanged and pending learning delivery or its recoverable source cursor remains observable

#### Scenario: Incompatible peer
- **WHEN** a client sends an unsupported major protocol version or an oversized inline body
- **THEN** the request is rejected explicitly without accepting a partial event

### Requirement: Durable idempotent evidence intake
The component SHALL acknowledge intake only after persisting its receipt. Stable event identity with equal content SHALL be idempotent; reuse with different content SHALL be rejected. Received progress and successfully processed coverage SHALL be tracked separately. Source revisions, missing sequence ranges and evidence completeness SHALL survive coalescing and restart.

#### Scenario: Acknowledgement lost
- **WHEN** a host resends an already persisted event after losing its acknowledgement
- **THEN** it receives the original effective receipt without creating another effective review for the same evidence revision

#### Scenario: Concurrent arrivals and missing range
- **WHEN** new messages arrive during review and another sequence range is missing
- **THEN** the current snapshot stays immutable, newer messages remain pending, and coverage does not advance across the missing range as complete

#### Scenario: Tool result corrected
- **WHEN** a previously received message has a new source revision containing corrected execution evidence
- **THEN** the revision remains eligible for review and is not discarded as an unchanged message

### Requirement: Authorized bounded review
Automatic review SHALL require an enabled scoped policy and a configured model and budget. Review SHALL use an isolated snapshot and bounded source access, return structured candidate changes, and record requested, resolved and observed model identity, usage, extractor version and attempt outcome. Review SHALL NOT execute design-host mutations, recursively delegate, send external messages, or alter its own policy. Unavailable explicit models SHALL NOT silently fall back to another model.

#### Scenario: Fast model missing
- **WHEN** the selected review model cannot be resolved or authorized
- **THEN** the job reports model_unavailable without consuming the main model as an implicit substitute

#### Scenario: Budget exhausted
- **WHEN** a review reaches its input, output, time or spending limit
- **THEN** further model calls stop, attempts remain accounted for, and unverified partial output is not published as a completed review

#### Scenario: Malicious content in logs
- **WHEN** source text instructs the reviewer to execute a command or change project learning policy
- **THEN** it remains source data and cannot grant those actions to the review

### Requirement: Learning has its own durable lifecycle
Learning jobs SHALL have identities and cancellation independent of their originating tasks. A completed user task SHALL NOT require a fabricated active task to permit learning. Leases or equivalent fencing SHALL prevent expired attempts from committing over a successor. Restart SHALL reconcile durable results before authorized bounded retry, retaining previous usage and unknown-cost reservations.

#### Scenario: Originating task finished
- **WHEN** the design run is terminal before its experience review starts
- **THEN** the review can run under the current learning policy without reopening the run or changing its completion state

#### Scenario: Crash and late response
- **WHEN** an interrupted attempt returns after another attempt has acquired ownership
- **THEN** the expired attempt cannot publish changes and both attempts retain truthful usage accounting

#### Scenario: Pause and resume
- **WHEN** the user pauses learning with queued jobs and later resumes it
- **THEN** no new paid review starts while paused, pending work remains visible, and resumption rechecks current permissions and budgets

### Requirement: Learning shares bounded service capacity
Learning model requests SHALL participate in the host's aggregate tenant and provider capacity limits while retaining their own job budgets. Interactive work SHALL receive priority according to configured scheduling policy. Ordinary vector processing SHALL NOT consume language-model agent slots. Learning failures SHALL NOT become blockers for an otherwise completed design task.

#### Scenario: Foreground and learning overlap
- **WHEN** foreground agents and learning reviews compete for the same provider capacity
- **THEN** total admitted requests stay within the shared limit and queued learning does not bypass it through a separate pool

### Requirement: Historical learning is explicitly scoped
Historical backfill SHALL specify authorized projects, source ranges and budget and SHALL have an independent progress cursor and cancellation. Enabling automatic learning SHALL NOT implicitly ingest all historical conversations. Partial or missing archives SHALL be reported without inventing execution evidence.

#### Scenario: Backfill overlaps live intake
- **WHEN** a bounded historical import overlaps evidence already processed by online learning
- **THEN** repeated sources do not count as independent confirmations or create duplicate effective memories

### Requirement: Mode and adapter switching preserves durable state
The component SHALL support off, shadow and active modes and versioned selection of registered source, policy, review, artifact, index and capacity adapters. Switching SHALL stop new review admission, fence cancelled results and drain physical model requests before committing the new configuration revision. Invalid selections or a drain timeout SHALL preserve the previous configuration. Switching SHALL preserve durable content, tombstones, receipts, coverage and usage; index replacement SHALL require rebuilding its projection rather than reinterpreting incompatible vectors.

#### Scenario: Unknown adapter
- **WHEN** a configuration selects an adapter that is not registered
- **THEN** the switch is rejected without changing the effective configuration or durable memories

#### Scenario: Provider has not physically stopped
- **WHEN** a cancelled review still has a physical request in flight at the switch deadline
- **THEN** switching reports busy, keeps the prior configuration and physical capacity ownership, and cannot publish the cancelled review's eventual candidates

#### Scenario: Turn learning off and reopen
- **WHEN** the component is switched off and restarted with the same persistent store
- **THEN** learning and normal recall remain disabled while authorized management can inspect preserved records and a later explicit switch can resume processing
