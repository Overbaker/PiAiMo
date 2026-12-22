# subagent-orchestration Specification

## Purpose

Enable a parent assistant to delegate bounded independent work to configurable faster agents while preserving authoritative execution, evidence-based review, tenant isolation and recoverable user-visible progress. Delegation remains optional and does not replace the existing task plan or host execution protocol.

## Requirements

### Requirement: Delegation is an optional independent capability
The system SHALL expose delegation through a replaceable execution boundary and SHALL preserve ordinary single-agent and deterministic saved-program behavior when delegation is disabled. The initial capability SHALL support one parent with non-delegating children and SHALL NOT require a workflow script or schedule.

#### Scenario: Feature disabled
- **WHEN** a new conversation runs with delegation disabled
- **THEN** no delegation tools or child model calls are introduced and existing execution behavior remains available

#### Scenario: Deterministic parameter program
- **WHEN** a saved parameter program is run through its deterministic path
- **THEN** the system does not invoke a parent or child model for orchestration

### Requirement: Parent controls task decomposition and identity
The parent SHALL be able to submit a bounded batch of independent tasks, read or wait for selected results, and cancel selected tasks. The service MUST bind authenticated ownership, parent run, plan generation and optional step identity. Repeated submission identity with identical content SHALL return the same tasks; changed content under that identity SHALL be rejected. Batch admission SHALL be atomic.

#### Scenario: Independent batch
- **WHEN** the parent submits independent code and research tasks within capacity
- **THEN** stable task identities are returned and eligible tasks run concurrently without requiring a workflow definition

#### Scenario: Replay of submitted batch
- **WHEN** the same submission is replayed after a connection failure
- **THEN** existing task identities are returned without duplicate child calls

#### Scenario: Invalid batch member
- **WHEN** any batch member has invalid ownership, required input or references
- **THEN** the whole batch is rejected before any member is started

### Requirement: Dynamic task configuration preserves authority
Children SHALL accept dynamically described purposes without requiring a fixed professional role. Optional presets SHALL supply defaults only. Model selection and tools MUST remain within the existing service and account authorization. Unavailable or incompatible capabilities SHALL return actionable diagnostics without silent provider fallback; the parent SHALL be able to select another permitted configuration or perform the task itself.

#### Scenario: Combined task without preset
- **WHEN** a task combines implementation and design critique without a registered role name
- **THEN** a general worker can execute the described task with authorized capabilities

#### Scenario: Disallowed override
- **WHEN** a caller requests a model or tool outside the actual allowed set
- **THEN** that capability is rejected regardless of the purpose text or preset

#### Scenario: Capable parent needs no delegation
- **WHEN** the parent can complete the requested work effectively itself
- **THEN** no child launch is required for task completion

### Requirement: Independent execution work is delegated concurrently by default
For nontrivial work with clear inputs, outputs and independent dependencies, the parent SHALL default to delegation when suitable child capacity is available. Multiple ready independent tasks SHALL be submitted as a batch and started without waiting for an earlier independent task to finish, within configured capacity. Direct execution exceptions SHALL have a concise reason such as low handoff benefit, unavailable model or inseparable context. The parent SHALL NOT duplicate delegated implementation while the child is working unless an explicit takeover cancels or supersedes that work.

#### Scenario: Two independent ready tasks
- **WHEN** code implementation and independent source research are ready and capacity permits two children
- **THEN** both model requests are in flight concurrently and their execution intervals overlap
- **AND** the parent can process other independent work or wait for results without serially launching the second task after the first completes

#### Scenario: Research determines implementation inputs
- **WHEN** an implementation task needs a result from unfinished research
- **THEN** the dependent task is launched after that result is available rather than using invented inputs to manufacture concurrency

#### Scenario: Parent chooses a direct exception
- **WHEN** the parent handles an otherwise delegable task directly
- **THEN** the dispatch record includes a short task-specific reason, without requiring a user approval step

#### Scenario: Generation-scale code is delegated and executed by reference
- **WHEN** a ready independent step needs code whose expected size is generation-scale and an allowed worker model with capacity exists
- **THEN** the parent submits it as a worker task instead of emitting the code itself
- **AND** after review the parent executes the accepted candidate through its existing artifact reference without re-emitting its content

#### Scenario: Parent works between delegation and consumption
- **WHEN** the parent has delegated required work and holds other ready independent work
- **THEN** the parent performs that other work and consumes child results at its next safe boundary
- **AND** no model turn is spent solely to check whether children have finished

### Requirement: Each child supports explicit fast model selection
The user SHALL be able to select a run-level fast model or an allowed set of worker models independently of the parent model. Each child SHALL accept an explicit configured model reference or managed alias within that policy. A single-model user lock MUST apply to all children. Missing, invalid or incompatible requested models SHALL return an actionable error and SHALL NOT silently inherit or fall back to the parent. Requested, resolved and observed model identity SHALL be recorded; missing or mismatched observed identity SHALL be reported honestly.

#### Scenario: Two children use the specified fast model
- **WHEN** the user selects fast model F1 and two independent children are dispatched
- **THEN** both children use F1 while running concurrently and the parent keeps its configured Astra model

#### Scenario: Distinct task models
- **WHEN** the user's permitted set contains F1 and F2 and the parent explicitly assigns one to each of two children
- **THEN** each concurrent request uses its assigned model and their task details show the separate identities

#### Scenario: Requested model unavailable
- **WHEN** F1 is unavailable or the worker fast model has not been configured
- **THEN** the system reports the configuration or capability error without using Astra as an unreported substitute

#### Scenario: Response identity differs
- **WHEN** a provider response does not match the resolved model and no configured alias mapping explains it
- **THEN** the task records model_mismatch rather than claiming successful compliance with the requested model

### Requirement: Skills and task context support progressive access
Children SHALL receive task-relevant context and references from a versioned authorized publication. Skill hints SHALL indicate initial guidance rather than a permanent reading restriction. Children SHALL be able to read additional authorized methods during the same task without restarting. Reads MUST preserve source/version identity and data authorization; missing optional hints SHALL be diagnostic rather than automatically fatal.

#### Scenario: Additional method needed
- **WHEN** a worker begins with code guidance and later needs an aesthetic method
- **THEN** it can read that method within the same authorized publication and the actual read is recorded

#### Scenario: Empty initial hints
- **WHEN** no skill body is hinted for preloading
- **THEN** the task can start with a light catalog and discover authorized guidance later

#### Scenario: Context exceeds limit
- **WHEN** supplied code and evidence exceed the selected context budget
- **THEN** the caller receives an actionable limit result or bounded reference-reading path without silently truncating essential inputs

### Requirement: All children share bounded admission and budgets
All child launches SHALL be subject to configured run, principal, service and credential/provider concurrency limits, finite queue capacity, deadlines and aggregate model-usage budgets. Task profiles SHALL be selectable within the authorized total budget rather than enforcing arbitrary domain-wide tool-call counts. Waiting for results SHALL NOT bypass these limits. Queues SHALL provide progress across eligible runs. Retries SHALL be bounded, classified and included in budgets; missing price information SHALL remain unknown.

#### Scenario: Saturated capacity
- **WHEN** submissions exceed concurrent capacity but fit queue capacity
- **THEN** excess tasks queue and start as capacity becomes available without exceeding any applicable limit

#### Scenario: Queue or budget exhausted
- **WHEN** queue capacity or remaining budget cannot admit a batch
- **THEN** the batch is rejected with an actionable capacity or budget result and no hidden unbounded queue is created

#### Scenario: Provider throttles
- **WHEN** a provider returns a transient rate-limit response
- **THEN** only a bounded retry respecting the provider limit can occur and sibling tasks retain their independent results

### Requirement: Successful child output is an immutable candidate
Child success SHALL require a validated result and persisted authorized output references. Children SHALL NOT execute host writes, change shared working scope or plan completion, or finalize the parent run. Code repairs MUST identify the baseline artifact and content hash. Parent acceptance MUST verify reference access and baseline freshness; concurrent candidates SHALL NOT overwrite one another.

#### Scenario: Two repairs for one baseline
- **WHEN** two children return different fixes for the same code
- **THEN** both candidates remain available and the parent explicitly selects or integrates them before execution

#### Scenario: Baseline or scope changed
- **WHEN** code, plan generation or relevant working scope changed after delegation
- **THEN** stale results are not automatically applied or associated with a reused step identity

#### Scenario: Model resolves with failure
- **WHEN** a model session terminates with an error or invalid structured output despite a normally resolved runtime call
- **THEN** the child is not marked succeeded and its partial output is identified as partial

### Requirement: Retrieval provides authorized verifiable evidence
Retrieval SHALL enforce principal, project and collection access on search and source reads and SHALL return source identity, version when available, location, access reference and retrieval time. Summaries SHALL distinguish sourced claims from unresolved applicability. An unavailable vector backend SHALL be reported explicitly; a direct retrieval operation SHALL NOT require a child model session.

#### Scenario: Relevant provision found
- **WHEN** a child retrieves a specification provision
- **THEN** its result identifies the source and provision location and states missing jurisdiction or version information before claiming applicability

#### Scenario: Vector backend absent
- **WHEN** vector retrieval is requested without a configured authorized backend
- **THEN** the capability reports unavailable without fabricating results or silently switching data sources

#### Scenario: Foreign or revoked source
- **WHEN** a task or history viewer requests an unauthorized or subsequently revoked source
- **THEN** source content and protected metadata are not disclosed

### Requirement: Parent owns authoritative visual review and completion
The parent SHALL retain planning, candidate acceptance, execution decisions and final review. Child success SHALL NOT satisfy existing execution, delivery or visual obligations. Required visual review MUST use the reviewing parent's actual image-read evidence for authorized reference images and current target previews. The parent SHALL distinguish required dependencies from advisory exploration. Only unresolved required dependencies SHALL add delegation completion blockers; advisory work SHALL be stopped or preserved without blocking an otherwise complete result. Consuming a validated candidate MAY record acceptance in the same operation. Required work SHALL NOT be relabeled to erase existing execution, delivery or visual obligations.

#### Scenario: Child describes a passing image
- **WHEN** a child claims the model looks correct but the parent has not read the required current images
- **THEN** visual approval and parent completion remain blocked

#### Scenario: Parent requests localized correction
- **WHEN** the parent reads a preview and identifies a concrete difference
- **THEN** it can delegate a bounded repair and execute the accepted candidate through the existing host path before capturing and reviewing again

#### Scenario: Code candidate ready
- **WHEN** a code child succeeds but the host result or required deliverable is missing
- **THEN** the user sees a candidate ready for review rather than a verified completed design step

#### Scenario: Optional alternative is still running
- **WHEN** the selected outcome is complete and an unselected advisory alternative is still running
- **THEN** the service can cancel that advisory work and finalize the outcome without an extra mandatory review step

#### Scenario: Child reads an image for advice
- **WHEN** an authorized vision-capable child reads a preview
- **THEN** its critique can inform the parent but its image receipt does not satisfy the parent's final review requirement

### Requirement: Result delivery is durable and does not race the parent
Terminal results SHALL be persisted before notification and delivered through revisioned, deduplicated receipts. Child callbacks SHALL NOT initiate concurrent parent model turns. Available completions SHALL be grouped at safe parent boundaries; only new validated result revisions SHALL count as progress. Automatic continuation SHALL honor existing run budgets and cancellation/input barriers.

#### Scenario: Simultaneous completions
- **WHEN** several children finish while the parent is active
- **THEN** their results are retained and grouped for the next safe boundary without concurrent parent prompts

#### Scenario: Crash between delivery and acknowledgement
- **WHEN** a parent result receipt is persisted but its acknowledgement is interrupted
- **THEN** recovery recognizes the receipt without duplicate effective consumption or repeated model wakeups

#### Scenario: Parent waiting for children
- **WHEN** the parent has yielded with required children pending
- **THEN** the run remains waiting and a new terminal result can resume the parent within the existing automatic-turn budget without polling model calls

#### Scenario: Parent steers a queued or running child
- **WHEN** the parent submits an authorized clarification to a child
- **THEN** it is retained for startup or delivered at the child's safe turn boundary without a competing prompt or lost task identity

### Requirement: Cancellation and restart preserve truthful outcomes
Parent cancellation SHALL stop new admission, cancel queued children and request abortion of running children and waits. Late output SHALL NOT revive cancelled work. Restart SHALL preserve terminal results and recorded usage while marking unfinished attempts interrupted. No model request SHALL resume solely because of restart. Explicit continuation SHALL inspect retained results before retrying missing work.

A worker stopped after producing a durable candidate SHALL retain its readable candidate references as explicitly partial output. Saving partial evidence SHALL NOT change the terminal state to success or grant execution/acceptance authority. Explicitly configured deadlines SHALL retain their bounded behavior; absence of a configured deadline SHALL NOT introduce an implicit wall-clock timeout.

#### Scenario: Cancellation races with saved candidate
- **WHEN** cancellation commits after a candidate was durably saved but before runner completion
- **THEN** the candidate remains readable as partial, the task remains cancelled, and no host execution is authorized

#### Scenario: Restart after an unresolved request
- **WHEN** a process restarts without final usage for an in-flight request
- **THEN** usage already recorded survives and retry cannot reset the run's recorded usage

#### Scenario: Next request fails after a candidate save
- **WHEN** a worker has saved a candidate before its next request fails
- **THEN** the task fails locally and retains the saved reference as partial for parent inspection

#### Scenario: Cancel races with completion
- **WHEN** cancellation commits before a child result is accepted
- **THEN** late output cannot mark the task successful, wake the parent or cause host execution

#### Scenario: Restart with mixed task states
- **WHEN** the service restarts with succeeded, queued and running children
- **THEN** succeeded outputs remain readable, unfinished attempts are interrupted, and no model calls occur until explicit continuation

#### Scenario: Child timeout
- **WHEN** a child exceeds an explicitly configured deadline or cannot honor abort promptly
- **THEN** it becomes timed out or interrupted, capacity follows physical settlement, and late output cannot revive the task

### Requirement: Delegation is visible without replacing the task plan
The Web interface SHALL show child task descriptions, model, queue/run/result-review state, actionable errors and authorized outputs under the existing run or plan detail. Refresh and reconnect SHALL restore revision-consistent state. Raw provider errors, internal paths, credentials and hidden reasoning SHALL NOT appear in public projections. Disabling new delegation SHALL preserve readable existing history.

#### Scenario: Multiple child activities
- **WHEN** children emit many execution events
- **THEN** detail rows update without flooding the main conversation or losing scroll, focus and expansion state

#### Scenario: Reload after completion
- **WHEN** the user reloads a run with accepted and rejected candidates
- **THEN** the same results and acceptance decisions remain visible and child success remains distinct from parent completion

#### Scenario: User inspects actual concurrency and routing
- **WHEN** two children execute concurrently
- **THEN** their task rows show their model identities, running state and overlapping start/end intervals
- **AND** queued time is distinguished from actual execution time

### Requirement: Rollout measures complete task outcomes
Enabling delegation for production roles SHALL require evidence of correct model routing, authority isolation, lifecycle recovery and representative end-to-end quality. Performance reports MUST include parent planning and review, child usage and aggregation overhead, compare against a single-parent baseline, and identify unmeasured capacity or price data.

#### Scenario: Fast children but slow overall task
- **WHEN** child generation is faster but parent coordination makes total delivery slower
- **THEN** the benchmark reports the regression rather than claiming speedup from child timing alone

### Requirement: Effective worker policy is consistent and attributable per run
The system SHALL expose the same effective default worker model in its authorized catalog, parent tool guidance and worker dispatch resolution. A run SHALL retain the effective policy revision, model choices, delegation tool exposure and availability evidence with its observation time. Missing historical or live readiness evidence SHALL be represented as unknown rather than disabled or healthy.

#### Scenario: Service default without run override
- **WHEN** an allowed service default is configured and a run has no worker override
- **THEN** catalog, parent guidance and dispatch agree on that default and its resolved identity
- **AND** absence of a run override does not disable delegation

#### Scenario: Historical snapshot unavailable
- **WHEN** a previous run lacks a worker policy or readiness snapshot
- **THEN** diagnostics distinguish missing historical evidence from the current service configuration and do not infer worker health

#### Scenario: Locked worker model
- **WHEN** the user has selected a permitted single-model lock
- **THEN** the effective catalog guidance and dispatch preserve that lock over service defaults

### Requirement: Direct work and delegation benefit are observable without extra interaction
For ready independent nontrivial work, the system SHALL retain the delegation decision or concise direct-execution exception with an existing dispatch event. It SHALL NOT require an extra user confirmation or standalone planning call to record that decision. Efficiency evaluation SHALL include child handoff, execution, parent integration and review, model identities and total usage, while preserving per-host-process write serialization and the parent's final review.

#### Scenario: Parent handles a low-benefit task
- **WHEN** the parent chooses direct execution because handoff benefit is low
- **THEN** the existing dispatch records the task-specific reason without an additional confirmation or tool round

#### Scenario: Independent candidates have complete inputs
- **WHEN** a permitted child batch processes two ready independent candidates
- **THEN** diagnostics expose actual overlap and requested, resolved and observed models
- **AND** the parent integrates the results without duplicating their implementation, and writes into one host process are never concurrent

#### Scenario: Revision depends on visual evidence
- **WHEN** a revision requires review of a preceding host result
- **THEN** it starts only after that evidence exists and is not counted as an independently parallelizable task

#### Scenario: Delegation has no end-to-end benefit
- **WHEN** comparable measurements show that handoff and review erase a child speed advantage
- **THEN** the evaluation reports that result and supports a reasoned direct-execution exception rather than claiming a speedup from child duration alone

### Requirement: Shared worker budgets are visible before and during delegation
The system SHALL disclose in existing orchestration context that worker token usage is recorded and shown only, and SHALL expose observed per-run usage (raw input, output, cache read and cache write), any input-equivalent usage, cost and a price-incomplete label through existing delegation, result and notice responses. Cached input tokens SHALL be identified with the price weight used for the input-equivalent display. This requirement governs visibility only: whether any token limit, threshold, reservation or budget decision exists is defined solely by the requirement "All children share bounded admission and budgets" of change `aimo-harness-orchestration`, and this visibility SHALL NOT raise or add limits, change model effort, reset spent usage, refuse, pause or stop work, consult a decision gate or add a user confirmation.

#### Scenario: Cached reads are visible in shared usage
- **WHEN** two workers of one run have used 125112 and 4394 tokens including cached input
- **THEN** the parent observes 129506 used tokens with raw cache usage, its price weight and the shared run scope, rather than inferring exhausted capacity, a timeout or an individual worker allowance
- **AND** no admission, request or task is refused, paused or stopped and no budget gate or pending budget decision appears because of that usage

#### Scenario: Cancellation and retry preserve spending
- **WHEN** a worker is cancelled or retried within the same run
- **THEN** already observed usage remains counted and visible after the cancellation or retry

#### Scenario: Budget guidance preserves prompt cache and authority
- **WHEN** a parent delegates independent modules
- **THEN** static guidance recommends relevant bounded inputs and batching known independent reads, while changing usage is carried in tool results rather than repeatedly changing the fixed system prefix
- **AND** usage projections expose only the authorized scope and do not grant host execution rights

### Requirement: Delegated artifact reads are bounded and selection-capable
Parent and worker retained artifact readers SHALL support exact JSON pointer pagination and bounded multiple-field selections. Worker reads SHALL NOT place oversized whole reports into model context by default. Independent text or JSON reads SHALL be batchable under one aggregate response bound. Every source SHALL be authorized before batch content is loaded; projections SHALL preserve source identities, explicit omissions and continuation offsets without granting host writes.

#### Scenario: Two large reports with zero cache hits
- **WHEN** a worker requests retained reports of 123955 and 193172 characters without a field selection
- **THEN** it receives bounded root projections with omitted-field pointers instead of both whole reports
- **AND** a batch response remains within 32 KiB regardless of cache availability

#### Scenario: Independent fields and pagination
- **WHEN** a worker selects several exact fields and a page of an object array
- **THEN** the result identifies omitted coverage and next offsets, permitting targeted continuation without new host investigation

#### Scenario: Unauthorized batch member
- **WHEN** any requested artifact is outside delegated/current authorized scope
- **THEN** the entire batch is rejected before any source content is loaded
