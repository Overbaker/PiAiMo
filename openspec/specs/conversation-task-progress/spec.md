## Purpose

让用户通过对话中的稳定任务计划了解复杂工作的目标、当前步骤、实际进展、可用成果和需要介入的问题，并在刷新、恢复及查看历史时保持可信且一致的状态，避免工具活动淹没主要信息。

## Requirements

### Requirement: Complex work exposes an outcome-oriented plan
The system SHALL show a persistent plan for multi-step work with a goal, stable step identities, dependencies, current activity and completed-step count. The plan SHALL be able to distinguish an overall outline, coherent work packages and executable leaf steps without counting non-executable grouping nodes as completed work. The assistant SHALL adapt the useful depth and breadth to the task's complexity, risk, deliverables and known project stage; it SHALL NOT impose a fixed step count or mandatory template merely because the task concerns architecture. Trivial conversational requests SHALL remain usable without a plan. Counts SHALL describe executable steps, not elapsed-time percentages or code/tool volume.

#### Scenario: Multi-step design request
- **WHEN** the assistant begins a complex design task
- **THEN** the conversation shows the overall direction, meaningful work packages, executable steps and current activity at the depth warranted by the request
- **AND** dependent executable steps cannot start while prerequisites remain incomplete

#### Scenario: Concept or early design exploration
- **WHEN** the request is exploratory, alternatives remain open, or the known project stage is concept or early design
- **THEN** the plan emphasizes intent, constraints, alternatives and decision points at a comparatively coarse useful grain
- **AND** it does not pretend that construction-level coordination or documentation detail is already resolved

#### Scenario: Developed design or construction delivery
- **WHEN** the requested work concerns developed design, technical design, construction documentation, specialist coordination or final delivery
- **THEN** the plan expands the affected work packages into sufficiently specific production, coordination, constructability, compliance, checking and issue-resolution steps
- **AND** the depth follows the actual scope and risk rather than a fixed taxonomy or fixed number of rows

#### Scenario: Ambiguous project stage
- **WHEN** the task can safely begin but its project stage is not explicit
- **THEN** the assistant infers a provisional planning depth from the requested outputs and available context and exposes that assumption concisely
- **AND** it can revise the plan with a reason when later evidence indicates a different depth

#### Scenario: Simple response
- **WHEN** the user requests a simple explanation without multi-step execution
- **THEN** a normal response is shown without an artificial task checklist

### Requirement: Completion reflects available evidence
The system SHALL distinguish proposed completion from verified completion. Each executable step in a sufficiently complex plan SHALL identify concise, task-specific completion checks and expected delivery where those are not self-evident. Checks SHALL be proportionate to the project stage and requested outcome: exploratory work can be checked against intent, constraints and comparison coverage, while technical or construction delivery can require applicable coordination, constructability, compliance, completeness and artifact checks. Host-dependent steps SHALL require known execution outcomes and required deliverables; non-host steps SHALL link a persisted delivered response or artifact. Declared checks SHALL supplement and SHALL NOT weaken authoritative execution, artifact, visual-review or run-completion gates. Plan completion SHALL NOT override the authoritative run outcome.

#### Scenario: Code exists but execution is unverified
- **WHEN** code is saved or a task is marked complete while execution is unknown or required output is missing
- **THEN** the step remains verifying or shows the applicable blocker and the run is not presented as complete

#### Scenario: Delivered research step
- **WHEN** a non-host step has a persisted response or artifact linked to it and completion is accepted
- **THEN** the step can be completed with navigation to that delivery without claiming that its subjective quality was automatically verified

#### Scenario: Early design option review
- **WHEN** an early-design option step declares checks for intent, principal constraints and comparison criteria
- **THEN** completion requires delivery covering those declared checks but does not fabricate downstream construction-detail verification

#### Scenario: Model self-review is distinct from professional verification
- **WHEN** the assistant supplies findings for declared checks and deliveries
- **THEN** the system records those findings as model self-review and requires coverage of every declared item alongside authoritative delivery evidence
- **AND** missing coverage remains verifying, while reported subjective findings are not presented as automatic professional approval

#### Scenario: Technical package misses a declared coordination check
- **WHEN** a technical or construction-delivery step is proposed complete but an applicable declared coordination, completeness or deliverable check lacks evidence
- **THEN** the step remains verifying or blocked with the unmet condition visible
- **AND** changing or deleting descriptive plan text does not erase already-established authoritative obligations

### Requirement: Progress and execution details have distinct visibility
The conversation SHALL keep the current task, meaningful progress, deliverables and actionable blockers visible while grouping raw execution activity and code details behind expandable controls in both active and completed runs.

#### Scenario: Many tool events within a step
- **WHEN** multiple tool events and recovered retries occur within one step
- **THEN** they update its execution details without adding a main-thread message for each event
- **AND** scrolling position, keyboard focus and expansion state are preserved

#### Scenario: Input or unresolved failure
- **WHEN** a task needs input, is blocked, is cancelled, or has an unknown execution outcome
- **THEN** its condition and applicable next action are visible without expanding tools or reading raw payloads

### Requirement: Plan revisions preserve task history
The system SHALL retain prior steps and explicit reasons for plan changes, including replacement, skipping and rework. Step identities SHALL NOT be reused across plan resets or runs. Completed work SHALL remain available in historical views.

#### Scenario: Rework after completion
- **WHEN** a completed step needs additional work
- **THEN** a new linked step represents the rework and the original completion and evidence remain accessible

#### Scenario: Plan reset or deletion
- **WHEN** a plan is cleared or a step removed
- **THEN** a revision records the reason and previous state, and subsequent steps cannot be confused with earlier numeric identities

### Requirement: Recovery preserves validated progress
The system SHALL restore the last accepted plan after refresh, reconnect, session restart and context compaction. Duplicate updates SHALL be idempotent; gaps SHALL trigger resynchronization. Separate runs and conversations SHALL remain isolated.

#### Scenario: Duplicate event and missing event
- **WHEN** a progress event repeats or a sequence gap occurs
- **THEN** the view neither duplicates steps nor regresses progress and obtains the authoritative state when required

#### Scenario: Restart after interrupted persistence
- **WHEN** the service restarts between tool-result persistence and progress projection
- **THEN** recovery reconciles the same update once and preserves its step/evidence associations

#### Scenario: Compaction and later run
- **WHEN** context is compacted or a later run starts in the same conversation
- **THEN** the current plan is recovered for its run and previous plans remain separately accessible

### Requirement: Progress boundaries and compatibility are preserved
The system SHALL validate and bound progress data, expose only authorized public fields and artifacts, preserve existing execution/resource boundaries, and support conversations without plan data. Invalid updates SHALL retain the last valid state and report a recoverable condition.

#### Scenario: Malformed or cross-conversation update
- **WHEN** a snapshot contains invalid state, exceeds documented bounds or references another conversation's evidence
- **THEN** it is rejected without replacing the valid plan or leaking its raw contents

#### Scenario: Legacy conversation or unavailable progress provider
- **WHEN** a conversation has no plan or the progress provider cannot load
- **THEN** normal messages, authoritative run status and results remain readable and no fabricated progress is displayed

#### Scenario: Quiet or disconnected execution
- **WHEN** no new execution evidence arrives or the connection is lost
- **THEN** the view retains the last confirmed activity and identifies elapsed waiting or reconnecting status without inventing percentage progress

### Requirement: Undelivered response steps fence later progress
Task updates SHALL return their verified state, distinct from model-proposed completion. A response step proposed complete but still awaiting delivery SHALL prevent starting or completing another step until its response is delivered and verified. The system SHALL NOT reassign a later step's text retroactively to manufacture missing evidence.

#### Scenario: Model switches before delivering its completed response step
- **WHEN** a model marks a response step complete and then attempts to start or complete another step before delivering the first response
- **THEN** the later update is rejected with the actual verification state and guidance to deliver the current response
- **AND** a subsequent response remains associated with the waiting step, after which later work can proceed

### Requirement: Premature normal stops receive bounded continuation
An unfinished task that stops normally without verified completion SHALL receive bounded automatic continuations of its existing session when its current blockers are absent or proven repairable. Historical failed executions with verified repair evidence SHALL NOT permanently prevent continuation. A rejected completion SHALL permit continuation only for repairable missing task, save or visual evidence; invalid authorization and unresolved side effects SHALL remain blocking. At most two consecutive non-transport continuations without new verified progress and eight total automatic follow-up model turns per run SHALL be allowed, including transport recoveries. Only newly verified steps, successful complete host executions or verified blocker resolution SHALL reset the stagnant-continuation limit; repeated inspection without resolved differences SHALL NOT reset it. Counters and verified-progress high-water marks SHALL survive service recovery. Continuation SHALL NOT duplicate the user request, fabricate verification, or replay existing host executions. Cancellation, shutdown, waiting input, unclassified or unresolved execution effects, non-repairable rejected completion and non-recoverable provider stops SHALL prevent automatic continuation. Recoverable transport failures SHALL follow the separately bounded model recovery requirements.

#### Scenario: Analysis stops before modeling
- **WHEN** a task returns only analysis while its requested modeling step is still pending
- **THEN** the same task continues with its persisted plan and existing evidence
- **AND** success still requires successful completion verification

#### Scenario: Repeated stop exhausts the bound
- **WHEN** the model normally stops without verification after two consecutive continuations with no new verified progress, or after eight total automatic follow-up turns
- **THEN** the task fails with an explicit explanation identifying the exhausted limit

#### Scenario: Verified steps continue across normal stops
- **WHEN** each continuation produces a newly verified step before stopping
- **THEN** the task can continue beyond two total attempts up to the overall limit, including a final completion-verification call
- **AND** merely editing the plan or proposing completion without evidence does not reset the stagnant limit

#### Scenario: Execution or verification requires intervention
- **WHEN** execution effects are unresolved, cancellation is requested, the provider fails without a classified recoverable transport condition, or completion was rejected for a non-repairable reason
- **THEN** no automatic continuation is started and the applicable failure or recovery state is preserved

#### Scenario: Repaired compilation failure does not poison later continuation
- **WHEN** a compilation failure is proven to have occurred before execution and its linked corrected execution succeeds with complete evidence
- **THEN** the original failure remains visible and no longer prevents continuation of the unfinished task
- **AND** an unrelated successful query cannot establish the repair

#### Scenario: Missing visual evidence is repaired after premature completion
- **WHEN** the model attempts completion before required visual review and no unsafe blocker exists
- **THEN** completion is rejected with the missing review requirements and the same task can continue within its remaining budget
- **AND** neither the failed completion attempt nor a changed summary substitutes for visual evidence

### Requirement: Actual model identities are observable
Task details SHALL identify provider/model values observed on actual assistant responses. Historical tasks without observed identity SHALL show an unknown state rather than the current configuration or the assistant's self-description. Public identity SHALL exclude credentials, endpoints and reasoning text.

#### Scenario: Assistant self-description disagrees with response metadata
- **WHEN** assistant text claims a different model than the response metadata
- **THEN** task details use the response metadata

#### Scenario: Old task has no model record
- **WHEN** task details load an old run with no observed model identity
- **THEN** the UI explicitly indicates that its actual model was not recorded

### Requirement: Current plan remains prominent and bounded
The conversation SHALL retain one compact current-plan region outside the scrolling message history throughout planning, execution and completion. It SHALL show current activity and verified completed-step count, with a progress indicator based on completed versus non-skipped steps. Preparation without a plan SHALL NOT invent counts. Expanded steps SHALL have a bounded height and independent scrolling; failures and input needs SHALL remain visible without claiming task success from step count alone.

#### Scenario: Long running conversation
- **WHEN** tool activity and messages exceed the conversation viewport
- **THEN** scrolling history leaves the plan at the same visible position and its current step/count continue updating

#### Scenario: Completed or failed run
- **WHEN** the current run finishes
- **THEN** its plan remains in the same compact location with the actual final condition and no duplicate plan card in the main message stream

#### Scenario: Refresh or switch conversation
- **WHEN** a user refreshes or switches conversations
- **THEN** the dock shows only the selected conversation's appropriate plan, and a simple conversation without a plan has no fabricated checklist

### Requirement: Process presentation is compact and not repeated at completion
Tool calls SHALL be represented by a compact per-run disclosure with concise tool names and statuses. The final result area and final assistant guidance SHALL NOT enumerate all tool calls, execution reports, process files or the full plan by default. Authorized execution evidence SHALL remain accessible through explicit details controls; actual user-facing findings and deliverables SHALL remain visible.

#### Scenario: Many tools before final delivery
- **WHEN** a run makes many tool calls and finishes
- **THEN** those calls update a compact Tools entry instead of expanding into individual message cards or a final report inventory
- **AND** opening details can still reveal their status and underlying execution evidence

### Requirement: Visual obligations participate in verified progress
Steps that require visual verification SHALL remain unverified until their current visual obligations are satisfied. Geometry generation and successful inspection SHALL remain available as intermediate evidence, without claiming appearance acceptance. Deleting or renaming a plan step SHALL NOT silently remove the task's visual obligations.

#### Scenario: Valid meshes with an empty viewport
- **WHEN** geometry execution succeeds but its required viewport review is empty or missing
- **THEN** the corresponding step remains visually unverified and task completion is refused

#### Scenario: A later run continues unfinished visual work
- **WHEN** the user continues the same unfinished modeling task in a later run
- **THEN** the remaining visual and delivery obligations remain accessible with their original evidence
- **AND** target identity and evidence freshness are checked before reuse

### Requirement: Planning guidance remains advisory and model-led
The system SHALL provide the model with concise principles, stage-sensitive heuristics and contrasting examples for useful decomposition while leaving semantic decomposition to the configured model. Guidance SHALL prefer meaningful outcomes and verification boundaries over uniform task size, tool-call narration or exhaustive micro-tasking. Hard validation SHALL be limited to safety, integrity, bounded data, dependency consistency and authoritative completion obligations; it SHALL NOT reject a sound plan solely for its number of levels, number of executable steps or vocabulary used for a project stage.

#### Scenario: Model chooses a compact but sufficient plan
- **WHEN** a complex request is adequately covered by a compact hierarchy with explicit execution and checking boundaries
- **THEN** the plan is accepted even if it uses fewer rows than a representative example

#### Scenario: Model expands a high-risk package
- **WHEN** the model identifies a high-risk or coordination-heavy portion of an otherwise compact task
- **THEN** it can deepen that branch without expanding unrelated branches to the same depth

#### Scenario: Plan becomes obsolete during work
- **WHEN** inspection, user input or execution evidence materially changes the necessary work
- **THEN** the model can revise, supersede or add the affected steps with a concise reason while preserving completed evidence and history

### Requirement: Hierarchical planning remains compatible and recoverable
Hierarchy, inferred planning context, completion checks and delivery expectations SHALL be bounded, schema-validated and additive to existing task-plan records. Parent references SHALL remain within the same plan, SHALL NOT form cycles and SHALL NOT substitute for execution dependencies. Existing flat plans and consumers that do not understand the added fields SHALL remain readable. Refresh, reconnect, service restart, continuation and context compaction SHALL restore the same hierarchy and criteria without silently flattening or duplicating steps.

#### Scenario: Existing flat plan is loaded
- **WHEN** a stored plan has no hierarchy or declared-check fields
- **THEN** it remains valid and is presented with its existing flat semantics

#### Scenario: Invalid hierarchy is submitted
- **WHEN** a plan update names a missing parent, creates a parent cycle, exceeds documented bounds or places an executable child beneath an invalid cross-run node
- **THEN** the update is rejected without replacing the last valid plan

#### Scenario: Context is compacted during a detailed plan
- **WHEN** the model resumes after compaction or bounded automatic continuation
- **THEN** it receives the persisted hierarchy, current executable step, declared checks and verified states needed to continue without rebuilding a shallower plan

### Requirement: Planning quality is validated on representative architectural work
Release acceptance SHALL evaluate the configured production model on representative architectural tasks spanning simple conversation, concept exploration, developed design and construction-oriented delivery. Evaluation SHALL assess whether plans are proportionate, hierarchically coherent, actionable and aligned with checks and deliverables. Acceptance SHALL NOT be based only on a minimum todo count, exact wording or scripted fixture output, and failure of a critical scenario SHALL NOT be hidden by average scores.

#### Scenario: Concept and construction prompts are compared
- **WHEN** equivalent project scopes are requested once as early design exploration and once as construction-oriented delivery
- **THEN** the latter demonstrates materially deeper applicable coordination and verification coverage while both remain concise enough to guide execution

#### Scenario: Over-planning and under-planning are reviewed
- **WHEN** representative real-model runs are assessed
- **THEN** acceptance records both missing necessary decomposition and unnecessary micro-tasking, together with the actual provider/model identity and retained plan evidence

#### Scenario: Simple prompt remains lightweight
- **WHEN** the representative suite includes a simple answerable request
- **THEN** it completes without a fabricated hierarchy, proving the guidance has not become a universal workflow gate

### Requirement: Plan UI prioritizes the current step with compact status signals
The persistent plan UI SHALL make the currently executing or verifying leaf step the primary progress information. Routine per-step states SHALL use compact color indicators instead of repeated visible status words, while retaining programmatic accessible names and non-color cues. Raw todo JSON, reducer snapshots, tool envelopes and internal execution payloads SHALL NOT appear in the normal user-facing plan surface. Actionable blockers and input requests SHALL remain readable in plain language rather than being reduced to color alone.

#### Scenario: Work is actively executing
- **WHEN** one executable leaf is running or verifying
- **THEN** its activity or title is visually prominent without requiring the user to expand the full hierarchy
- **AND** previously completed leaves use compact success indicators instead of repeated success labels

#### Scenario: User inspects the plan with assistive technology
- **WHEN** status dots are rendered or focused
- **THEN** each exposes an accessible state name and a shape, icon or structural cue sufficient to avoid color-only meaning

#### Scenario: Todo tool returns a JSON snapshot
- **WHEN** the model receives todo state or an internal execution record contains structured JSON
- **THEN** the normal plan and conversation surfaces render only the authorized human-oriented projection and do not display the raw JSON

#### Scenario: Step needs intervention
- **WHEN** a step is blocked, unknown or waiting for user input
- **THEN** the current-step area presents a concise human-readable reason and next action in addition to its compact status indicator

### Requirement: Plan tool preconditions are stated in its guidance
Every validation rule that can reject a plan tool call SHALL be stated in the guidance and parameter descriptions the model receives, using the same condition wording the rejection uses. A rejection SHALL NOT introduce a precondition the model could not have known from the tool definition.

#### Scenario: Adding a step after work has started
- **WHEN** the plan already contains a step that is no longer pending and the model adds a new step
- **THEN** the tool guidance visible to the model already states that a `reason` is required in this case

#### Scenario: Guidance and validator stay in sync
- **WHEN** a new rejection condition is added to the plan tool
- **THEN** a test fails unless the guidance text names the same condition

### Requirement: Preparation evidence does not require future model delivery
A response-delivery preparation step SHALL be verifiable from its delivered findings and resolved execution evidence without first passing the future model's visual acceptance. Host activity alone SHALL NOT change its declared delivery. Unknown or failed effects SHALL remain blocking, and final task completion SHALL still require every applicable visual obligation.

#### Scenario: Facade inspection precedes modeling
- **WHEN** the preparation step inspects the existing facade and delivers its scope findings while the reference-driven final facade is not built yet
- **THEN** that preparation step can complete and its dependent modeling step can start
- **AND** final completion remains refused until the new facade has current visual evidence

#### Scenario: Preparation execution remains unknown
- **WHEN** a response step has an unresolved host execution
- **THEN** its response alone cannot mark it verified

### Requirement: Verification feedback supports bounded recovery
The plan tool SHALL expose the reason for an unverified completion proposal and any recorded superseding relationship. Its guidance SHALL direct the model to resolve that reason using available state rather than repeat unchanged status queries or ask users to repair internal task state.

#### Scenario: Visual evidence is pending
- **WHEN** a model delivery step cannot complete because visual review is pending
- **THEN** its tool result names that missing review and the required next action

#### Scenario: Rework is created
- **WHEN** an accepted rework step supersedes a prior completed proposal
- **THEN** the returned verified step includes the persisted replacement relationship

### Requirement: Script inspection output remains available to the model
Captured script print output SHALL be preserved in a managed result artifact alongside return values. Output bounds SHALL be explicit, and truncation SHALL be indicated rather than silently returning only a boolean.

#### Scenario: Script prints document metadata and returns true
- **WHEN** a successful script reports units and layers through captured print lines
- **THEN** the model can read those lines from the original execution result without rerunning the inspection

#### Scenario: Script output exceeds context bounds
- **WHEN** captured print output exceeds the managed diagnostic limit
- **THEN** a bounded prefix and a truncation indication are returned

### Requirement: Nonvisual diagnostics do not acquire appearance obligations solely from code execution
An explicit user request limited to nonvisual diagnostics with unchanged geometry SHALL verify execution output without requiring appearance acceptance or viewport changes. This SHALL NOT grant additional execution authority or settle failed/unknown effects. Modeling requests and mixed requests that also generate or modify geometry SHALL retain visual verification. Erroneous legacy diagnostic appearance records SHALL remain historical rather than being falsely marked passed.

#### Scenario: Print-only diagnostic in a cropped existing viewport
- **WHEN** the user requests only a print/output diagnostic and keeps geometry unchanged
- **THEN** verified print results can complete without reframing the viewport or passing an unrelated appearance obligation

#### Scenario: Diagnostic also asks for modeling
- **WHEN** the user also requests new or modified model geometry
- **THEN** the diagnostic wording does not waive the model appearance requirement

### Requirement: Plan bookkeeping does not occupy a model turn of its own
Completing one execution leaf and starting the next SHALL be expressible in a single plan call that commits both halves or neither, and that call SHALL be accepted in the same model turn as the substantive tool call the next leaf begins with. Evidence, review, dependency and in-progress rules SHALL apply to each half exactly as they would to two separate updates; combining them SHALL NOT relax any of them. The in-progress limit is the one defined in "Independent execution leaves may be in progress concurrently" (per work package), not one plan transition per model turn; a transition SHALL NOT leave more leaves in progress than that limit allows. Plan steps do not schedule host executions; execution serialization and evidence attribution follow "Host writes are serialized per host process, not by plan steps" and "Execution attribution uses explicit package and step identity".

#### Scenario: Complete and start in one turn
- **WHEN** the parent finishes a leaf with its declared review and immediately begins the next leaf's first read
- **THEN** the completion, the start and the read are accepted from one model turn and the plan shows exactly one leaf of the parent's work package in progress

#### Scenario: One half is refused
- **WHEN** the completion half passes but the leaf to start fails verification or a dependency check
- **THEN** the whole call is refused, the plan is unchanged, and the notice names the refused half and its reason

### Requirement: Independent execution leaves may be in progress concurrently
Execution leaves whose dependencies are all verified complete SHALL be allowed to be in progress at the same time when they belong to different work packages; within one work package at most one leaf SHALL be in progress at a time. The parent's own leaves form the parent's work package; a leaf delegated to a worker with an explicit step identity belongs to that worker's package. The in-progress state of plan leaves SHALL NOT admit, block or serialize host execution: writes are serialized per host process as defined in "Host writes are serialized per host process, not by plan steps", and every call and artifact is attributed as defined in "Execution attribution uses explicit package and step identity". "Lane" MAY group leaves for presentation only. Completion evidence SHALL remain attributed to its own leaf; a leaf SHALL NOT be completed with evidence produced for another leaf.

#### Scenario: Variant pipeline
- **WHEN** a plan has ten independent variant leaves, the parent's package is executing variant three on the host, and the variant four leaf is delegated to a worker
- **THEN** the worker's leaf can be in progress and its candidate prepared without waiting for variant three's review

#### Scenario: Two leaves of one package
- **WHEN** the parent tries to start a second leaf of its own package while another of its leaves is in progress
- **THEN** the start is rejected with the existing one-per-package notice and the plan is unchanged

#### Scenario: Two packages writing the same host process
- **WHEN** leaves of two work packages are both in progress and both write to documents of the same Rhino process
- **THEN** both leaves stay in progress while their executions run one after another through that host's queue

#### Scenario: Evidence attribution
- **WHEN** a preview captured for variant three is offered as completion evidence for variant four
- **THEN** the completion is rejected with the existing evidence notice

### Requirement: Dependent plan initialization is batchable and replay-safe
The plan tool SHALL support creating a bounded batch of dependent steps within one call, atomically validating the complete batch and preserving existing history, evidence and completion rules. Replay of the same accepted call SHALL return the existing result without duplicate steps. Recovery within the same run SHALL reuse its accepted plan; distinct runs SHALL retain distinct step identities and explicit evidence lineage.

#### Scenario: Three dependent outcomes
- **WHEN** the parent creates survey, modeling and save steps with valid dependencies in one batch
- **THEN** all steps and dependencies are accepted together without separate model rounds for each creation

#### Scenario: Invalid dependency in a batch
- **WHEN** a submitted batch contains an unknown dependency or a cycle
- **THEN** the whole batch is rejected without changing the prior valid plan

#### Scenario: Replayed call after interruption
- **WHEN** an accepted batch call is replayed after session interruption
- **THEN** its original steps and receipt are returned without creating another plan

#### Scenario: Save recovery in the same run
- **WHEN** a run resumes with an interrupted save and an existing accepted plan
- **THEN** its verified modeling progress and pending save step are restored without weakening delivery evidence requirements
