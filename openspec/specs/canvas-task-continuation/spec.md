# canvas-task-continuation Specification

## Purpose
Any task card on the canvas, running or finished, can be the input of the next conversation turn. The finished latest task of its conversation continues there on the same Pi transcript with full history; any other task branches Pi-style into a new conversation whose transcript is the copied path up to that task, which is the only thing the branch inherits. Every run records its start and end in its Pi transcript, and the canvas draws the resulting lineage.

## Requirements

### Requirement: A task card is an exact conversation input
The canvas SHALL let the user mark any task card (a placement whose `resourceRef.kind` is `task`, running or finished) as the input of the next dialogue-dock submission. The draft SHALL hold at most one task input as `CanvasAreaDraft.taskInput { runId, placementId }`; a later selection SHALL replace the earlier one. Artifact references in `draft.references` SHALL remain independent and MAY coexist with the task input. The dialogue dock SHALL show the task input as a removable pill with the run's status, and SHALL show an advisory hint ("将延续当前对话" or "将从此处分支") that the service MAY override at acceptance.

#### Scenario: Selecting a running task card
- **WHEN** the user chooses "从此分支" on a task card whose run is `running`
- **THEN** `draft.taskInput` names that run and placement, the dock shows a pill with status "进行中", and the hint reads "将从此处分支"

#### Scenario: Second selection replaces the first
- **WHEN** the user marks task A and then task B as input
- **THEN** `draft.taskInput` names only B and the dock shows one task pill

#### Scenario: Removing the task input
- **WHEN** the user removes the task pill or removes the referenced card from the area
- **THEN** `draft.taskInput` is absent and artifact references are unchanged

### Requirement: Submission freezes the ancestor and the service classifies continue or fork
A canvas submission with a task input SHALL freeze `RunIntent.previousRunId = taskInput.runId` and SHALL address the source run's conversation. Inside the acceptance transaction the service SHALL classify the submission as `continue` exactly when the source run is `terminal` and is the last accepted run of its conversation, and as `fork` in every other case (source not terminal, or later runs already accepted). The client SHALL NOT submit a mode. The receipt SHALL report `RunReceipt.lineage { sourceRunId, sourceConversationId, mode, boundaryEntryId }` and the new run SHALL carry the same `Run.lineage`. A mismatch between `draft.taskInput.runId` and `previousRunId` SHALL fail with `canvas_task_input_changed`; a source outside the actor's principal, project, board or task area SHALL fail with `canvas_task_source_forbidden`; a missing source run, conversation or placement SHALL fail with `canvas_task_source_unavailable`.

#### Scenario: Terminal tail continues the same conversation
- **WHEN** the source run is terminal and no later run exists in its conversation
- **THEN** the new run is accepted in the same conversation on the same transcript, `lineage.mode` is `continue`, and earlier transcript entries are unchanged

#### Scenario: Mid-chain source forks
- **WHEN** the source run is terminal but a later run was accepted in the same conversation
- **THEN** the receipt reports `mode: fork` and a new conversation whose transcript contains only the path up to the source run's end

#### Scenario: Running source forks without blocking
- **WHEN** the source run is `running`
- **THEN** the submission is accepted with `mode: fork` (no `conversation_busy`), the source run keeps running, and its later results stay in the source conversation

#### Scenario: Race is resolved at acceptance
- **WHEN** the client predicted "continue" but another submission made the source non-tail before acceptance without changing the area revision
- **THEN** the service accepts with `mode: fork` and the receipt says so; if the area revision also changed, the existing `canvas_area_stale` rejection applies

### Requirement: Every run has a recorded transcript boundary
The service SHALL record for each run the Pi transcript entry that starts it (the `aimo.run` marker), the number of prompt attempts, the last complete turn, and the entry that ends it (an `aimo.run_end` marker appended after the run's transcript writing stops and before terminal state is published). A complete turn is a persisted assistant message with `stopReason = 'stop'` after every tool call of its turn (since the last user or custom message) received exactly one result. A resumed run SHALL keep its first start entry and increment the attempt count. The boundary SHALL be persisted in the run record and projected read-only as `Run.transcriptBoundary`; after a crash it SHALL be rebuilt from the in-band markers. If sealing fails the run SHALL still reach its outcome, without an end boundary, and forking from its end SHALL be refused with `fork_boundary_unknown`. Parameter-program and saved-workflow sessions SHALL record the same markers.

#### Scenario: Boundary survives restart
- **WHEN** the service restarts after a run finished but before its record was updated
- **THEN** the boundary is rebuilt from the `aimo.run` and `aimo.run_end` markers and equals what would have been recorded

#### Scenario: Resume keeps one segment
- **WHEN** an interrupted run is resumed
- **THEN** a second `aimo.run` marker is appended, `attempts` becomes 2, and `startEntryId` is unchanged

### Requirement: A fork copies exactly the selected path, Pi style
A fork SHALL create a new conversation with its own transcript file produced by Pi's `createBranchedSession` from a read-only staging copy of the source, using as leaf: the source run's `endEntryId` when the source is terminal, otherwise the source run's `lastCompleteTurnEntryId`, otherwise the last complete turn before the source's start marker. The service SHALL NOT write to, fsync, or open with a writable manager the source transcript. A terminal source without a boundary SHALL fail with `fork_boundary_unknown`; a terminal segment with unmatched tool calls SHALL fail with `fork_boundary_incomplete`; no complete turn anywhere SHALL fail with `fork_no_complete_turn`; a source larger than 64 MiB SHALL fail with `fork_snapshot_too_large`. The new transcript SHALL end with an `aimo.fork` custom entry naming source conversation, source run and boundary entry, and its header SHALL point at the source transcript path. The new conversation SHALL carry `forkedFrom { sourceConversationId, sourceRunId, boundaryEntryId, createdAt }` and SHALL join the area's `discussionRefs` as another discussion thread, which the dialogue dock then follows. The transcript file SHALL be durably installed before the database transaction commits; a failed acceptance SHALL leave no committed conversation, run or placement.

#### Scenario: Source bytes unchanged
- **WHEN** a fork completes while the source run is appending
- **THEN** the source transcript's prefix that existed at snapshot time is byte-identical afterwards and the source's later entries are absent from the fork

#### Scenario: Unfinished tool call excluded
- **WHEN** the running source has issued a tool call whose result is not yet persisted
- **THEN** the fork's last entry is the last complete assistant turn before that call

#### Scenario: Retry creates one fork
- **WHEN** the same `clientRequestId` is resubmitted after a lost response
- **THEN** the stored receipt is returned and no second conversation, run or placement exists

### Requirement: The copied transcript is the only inherited evidence
A forked conversation SHALL inherit its source's history only as the copied Pi transcript. Its first run SHALL start a new continuation chain in its own conversation: no ancestor run, execution fact, obligation, plan, worker candidate or artifact authority of the source SHALL enter the branch's ledger checks, and source artifacts SHALL be usable by the branch only through its own explicit inputs. Continuing a chosen task in its own conversation SHALL make that task the run's explicit ancestor (`continuationOfRunId`) regardless of wording. Every prompt in a forked conversation SHALL include `inheritedHistory` guidance in `aimo.context` stating that history is reference material and grants no execution authority. Worker results of the source SHALL be delivered only to the source run.

#### Scenario: Late source worker
- **WHEN** a worker of the running source finishes after the fork
- **THEN** its result is delivered to the source inbox and the branch's evidence and deliverables are unchanged

#### Scenario: Source artifact is not a branch deliverable by ancestry
- **WHEN** the branch calls `aimo_complete` with an artifact the source produced and the branch never received as an input
- **THEN** completion rejects it with `artifact_forbidden`

#### Scenario: Continuing a chosen task keeps its obligations
- **WHEN** the user continues the latest finished task with a new request that does not read like a continuation
- **THEN** the new run's `continuationOfRunId` is that task and the task's delivery obligations stay in force

### Requirement: A fork copies the source working set
At fork acceptance the service SHALL create the new conversation's working set at revision 0 as a copy of the source working set's entries, `routingMode` and `deliveryMode`, preserving entry provenance; afterwards the two working sets evolve independently. A fork submission carrying `action.scope` SHALL fail with `fork_scope_rejected` because the scope addresses the source revision. Concurrent `edit` grants on one host target from source and branch SHALL be serialized by the existing host lease.

#### Scenario: Branch starts with the same scope
- **WHEN** the source working set grants edit on document D and the user forks
- **THEN** the branch working set revision 0 grants edit on D, and a later change in the source does not appear in the branch

### Requirement: Lineage is projected as a canvas edge
The canvas SHALL draw a non-editable edge from the source task card to the new task card for every run whose `frozenInput.previousRunId` and own run both have task placements in the area, derived on the client and never stored as a `DesignGraphRelation`. Continue edges use the primary color and label "延续"; fork edges are dashed tertiary with label "分支". The edge SHALL be hidden at the overview zoom level. The new task placement SHALL be root-level, 340×250, at x = source absolute x + source width + 30, and y = source absolute y for continue or source absolute y + source height + 30 for fork; without a task input the existing rightmost + 30 rule remains.

#### Scenario: Edge survives refresh
- **WHEN** the page is reloaded after a continuation was accepted
- **THEN** the edge is drawn again from the persisted `previousRunId`

#### Scenario: Legacy run without boundary
- **WHEN** the source run predates boundary recording
- **THEN** continuing from it as terminal tail succeeds with `boundaryEntryId: null`, and forking from it fails with `fork_boundary_unknown` and a message naming the reason
