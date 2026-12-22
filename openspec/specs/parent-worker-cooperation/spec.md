# parent-worker-cooperation Specification

## Purpose
Defines how a parent assistant spends its model turns when workers are available: decision-shaped turns stay with the parent, generation-shaped content leaves it as worker candidates, independent calls share one turn, and waiting for children never costs a model turn — all measured so that no optimization can hide a quality regression.

## Requirements

### Requirement: Parent turns are classified by output shape
The system SHALL classify every parent tool call as decision-shaped or generation-shaped from observable facts, not from the model's self-description. A decision-shaped call selects, orders, accepts, rejects, cancels, steers, starts or completes existing work, or reads evidence to judge it; its output is a reference, a status transition or a bounded finding. A generation-shaped call emits new content that becomes an artifact, a program, a candidate or a worker instruction. Host execution, visual review, plan transitions, working-set changes, completion and delegation control SHALL always be decision-shaped and SHALL remain with the parent. Code creation, parameter-program publication and candidate drafting SHALL be generation-shaped. The classification SHALL be stable across runs and SHALL be recorded with the existing trace so that later evaluation does not depend on prompt text.

#### Scenario: Execution after reviewing a candidate
- **WHEN** the parent reads a worker candidate, accepts it and executes it by reference
- **THEN** the read, the acceptance and the execution are all recorded as decision-shaped turns

#### Scenario: Parent emits a program itself
- **WHEN** the parent publishes a parameter program from its own output
- **THEN** that call is recorded as generation-shaped together with its output size, regardless of any orchestration reason attached

#### Scenario: Classification survives prompt changes
- **WHEN** tool guidance wording changes between two releases
- **THEN** the same sequence of tool calls yields the same classification

### Requirement: Generation-shaped work leaves the parent when policy allows
When a generation-shaped step is ready, independent and an allowed worker model with capacity is configured, the parent SHALL produce it as a worker candidate rather than emitting the content itself. A direct exception SHALL carry a task-specific reason and SHALL NOT be recorded as unknown. Accepted candidates SHALL be executed through their existing reference; the parent SHALL NOT re-emit accepted content. Model assignment SHALL follow measured suitability: code candidates use the configured code worker model; bounded advisory or verification tasks use a configured fast model; read-only summarization whose expected output is small SHALL NOT be delegated because handoff cost exceeds its benefit.

#### Scenario: Large program with capacity available
- **WHEN** a step requires a program of generation scale and the code worker model has capacity
- **THEN** the parent delegates it, reviews the returned candidate and executes it by reference

#### Scenario: Small read summarized directly
- **WHEN** the parent needs a short reading of an authorized artifact
- **THEN** it reads and judges the artifact itself without creating a worker task

#### Scenario: Direct generation without reason
- **WHEN** the parent emits generation-scale content itself while a suitable worker was available and gives no task-specific reason
- **THEN** the dispatch is recorded as an unexplained direct generation and is visible in the run's cooperation metrics

#### Scenario: Advisory check on a fast model
- **WHEN** the parent needs a bounded design or numeric cross-check with no host effect
- **THEN** it can delegate that check to a configured fast model while continuing its own work

### Requirement: Independent calls within a turn are batched
Within one parent model turn, calls that do not depend on each other's results SHALL be emitted together. Read-only inspection, plan bookkeeping and worker control calls SHALL NOT be spread over consecutive turns when their inputs are already known. The runtime SHALL execute batched independent calls concurrently and SHALL return all results to the same turn. Calls that require a prior result in the same turn, including host execution that must be reconciled before the next write, are excluded and SHALL remain sequential.

#### Scenario: Several known artifacts to read
- **WHEN** the parent already knows which authorized artifacts it must read before deciding
- **THEN** it reads them in one turn and their execution intervals overlap

#### Scenario: Execution stays sequential
- **WHEN** a host write depends on the reconciled outcome of the previous write
- **THEN** the second write waits for that outcome and the wait is not counted against turn density

#### Scenario: Consecutive same-tool single calls
- **WHEN** a run contains consecutive turns each carrying exactly one call of the same batchable tool
- **THEN** the run's cooperation metrics report that chain and its length

### Requirement: Waiting for children never costs a model turn
After delegation the parent SHALL continue independent work or yield; it SHALL NOT issue repeated result queries whose only purpose is to learn whether children have finished. Child completions SHALL reach the parent through the existing grouped delivery at a safe boundary. A result query that returns nothing new SHALL be visible in metrics as a polling turn.

#### Scenario: Parent yields with required work pending
- **WHEN** the parent has no other independent work while required children run
- **THEN** it yields and is resumed by the delivery of new results without intermediate model turns

#### Scenario: Two consecutive empty result queries
- **WHEN** the parent issues two result queries in a row that return no new revisions
- **THEN** both are counted as polling turns in the run's cooperation metrics

### Requirement: Cooperation optimizations preserve output quality
Any change to guidance, batching or delegation defaults that claims a turn or time reduction SHALL be evaluated on equivalent inputs against the prior behavior, with deliverables compared by the existing completion, execution and visual evidence rules. A reduction in turns SHALL NOT be reported as an improvement when the compared deliverable fails a gate the prior run passed. Comparisons SHALL state the model identities and worker configuration in effect.

#### Scenario: Fewer turns but a failed visual gate
- **WHEN** an optimized run uses fewer model turns but its result fails a visual review the baseline passed
- **THEN** the evaluation reports a regression rather than an improvement

#### Scenario: Equal deliverables with fewer turns
- **WHEN** an optimized run passes the same gates with the same deliverable classes and fewer model turns
- **THEN** the evaluation reports the turn and time reduction with the compared model identities

### Requirement: Worker candidates are compile-checked against the host reference set before delivery
When a worker saves a code candidate for a host lane, the service SHALL compile it with the same compiler, the same reference assembly set and the same pinned versions that the host uses to execute that lane, without loading or running the candidate. The Rhino C# lane (`CSharpCode`) SHALL be checked against the RhinoCommon reference set and the Grasshopper C# lane (`GhCode`) against the Grasshopper reference set, with parameter placeholders checked as their declared defaults. A lane SHALL be checked only when the running compile service advertises it; otherwise the result SHALL be `not_run` naming the unsupported lane, and a candidate whose lane is neither declared nor honestly inferable SHALL be `not_run` rather than compiled against a guessed reference set. The result SHALL be returned to the worker in the same tool result as one of `compiled`, `errors` with bounded diagnostics carrying line and column, or `not_run` with a stated reason, and SHALL be recorded with the candidate so that a replay returns the original verdict. Only a `compiled` candidate SHALL be delivered to the parent as ready for review; an `errors` or `not_run` candidate SHALL still be announced to the parent as finished but not ready, and an `errors` candidate SHALL remain readable to the worker for repair within its own loop. A request to execute a candidate whose recorded verdict is `errors` SHALL be refused before any host dispatch with the recorded diagnostics. Hosts do not report their reference assembly versions; the verdict SHALL record the host version as unknown, SHALL name the reference versions it compiled against, and SHALL NOT claim that those versions match the host. The check SHALL be bounded in time and size, SHALL run in an isolated process that has no access to host targets, artifacts of other tasks or the service's persistent volume beyond a temporary directory, and SHALL never execute the candidate.

#### Scenario: Candidate uses an API on the wrong type
- **WHEN** a worker saves a candidate that calls a mesh-only method on a Brep
- **THEN** the save returns `errors` with the diagnostic's line and column and the parent is notified that the task finished without a ready candidate

#### Scenario: Worker repairs within its own loop
- **WHEN** a worker receives `errors` and saves a corrected candidate
- **THEN** the corrected candidate is compiled again and, if `compiled`, becomes the single ready candidate for that task without a new delegation

#### Scenario: Grasshopper candidate
- **WHEN** a worker saves a `GhCode` candidate and the running compile service advertises the Grasshopper lane
- **THEN** it is compiled against the Grasshopper reference set and a type error is reported with line and column before any host execution
- **AND** when the service does not advertise that lane the save returns `not_run` naming the lane instead of compiling against Rhino references

#### Scenario: Parent tries to execute a failed candidate
- **WHEN** the parent requests execution of a worker candidate whose recorded verdict is `errors`
- **THEN** the request is refused before dispatch with the recorded diagnostics and no execution is created

#### Scenario: Host version is unknown
- **WHEN** a candidate compiles against the packaged reference set and the selected host has not reported its reference versions
- **THEN** the verdict records the host version as unknown and names the packaged reference versions, and it does not state that they match the host

#### Scenario: Compile check exceeds its bound
- **WHEN** compilation does not finish within the configured time or the candidate exceeds the size bound
- **THEN** the save returns `not_run` with that reason and the worker is not left waiting on the check

#### Scenario: Compile check is isolated
- **WHEN** a candidate contains code that would read files or open network connections if executed
- **THEN** the check only compiles it; nothing is executed and no path outside the temporary directory is touched
