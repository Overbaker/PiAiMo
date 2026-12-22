# typed-decision-gates Specification

## Purpose
定义在有限枚举选项中做快速判断的决策门（Jev，经 OpenRouter `/api/alpha/decisions`）的共用调用契约——结构化状态、置信阈值、超时、确定性回退、trace 与建议来源/用户改写——以及 `worker_stop`、`routing`、`link_purpose` 三个门的触发时机与回退选项；门不可用时行为必须确定且不阻塞工作。

## Requirements

### Requirement: Decision gates choose among enumerated options with deterministic fallback
Every decision gate SHALL send structured state and an enumerated option list to the decision model and SHALL accept only one of those options. A gate SHALL have a confidence threshold (default 0.85) and a timeout (default 1500 ms, set from the 2026-09-24 production smoke in which the decision endpoint answered in 374–787 ms). The gate SHALL return its declared fallback option when the gate is disabled, the model is unavailable, the call exceeds the timeout, the response envelope is malformed, the option is outside the list, or the confidence is missing, not a finite number in [0, 1] or below the threshold. A response arriving after the timeout SHALL be discarded. A gate result SHALL be applied at most once, SHALL NOT overwrite a value the user has confirmed and SHALL NOT affect a run that has already terminated. Every gate call SHALL record in the trace the gate name, input digest, returned option, confidence, latency and whether the fallback was used. Gates SHALL NOT generate free text and SHALL NOT receive images.

#### Scenario: Low confidence
- **WHEN** the model returns an allowed option with confidence 0.6
- **THEN** the gate returns its fallback option and the trace marks the fallback

#### Scenario: Option outside the list
- **WHEN** the model returns a value that is not one of the enumerated options
- **THEN** the gate returns its fallback option and records an invalid-response reason

#### Scenario: High confidence but invalid option
- **WHEN** the model returns an option outside the list with confidence 0.99
- **THEN** the gate returns its fallback option

#### Scenario: Late suggestion after user confirmation
- **WHEN** a link purpose suggestion arrives after the user already confirmed a purpose for that link
- **THEN** the suggestion is discarded and the confirmed purpose is unchanged

#### Scenario: Model unreachable
- **WHEN** the decision endpoint does not answer within the timeout
- **THEN** the caller proceeds with the fallback option without waiting further

### Requirement: Worker stop gate decides recovery of an unexpectedly stopped worker
The `worker_stop` gate SHALL be consulted once when a worker session ends without delivering its result, for one of these stop reasons taken from the worker's own termination paths: `provider_error` (the final turn ended in a provider error), `timeout` (the configured task deadline), `context_overflow` (the session still overflowed after its own compaction), `turn_limit` (the tool-loop turn guard stopped it), `no_result` (it stopped with no text, candidate or required structured result) and `execution_error` (a local request failure or runner error during the session). Cancellation, service restart, model identity mismatch and setup or configuration failures before the session ran SHALL NOT consult the gate and SHALL be reported to the parent unchanged. No gate SHALL be consulted because of token usage.

Its state SHALL contain only these enumerated facts: the stop reason code, the number of completed turns, whether the worker saved candidates and how many, the error code of the last failed tool call (or none), the session's context usage as an integer percentage (or unknown), and how many earlier tasks the work package already had. It SHALL NOT contain free text, titles, instructions, transcript excerpts or model output. Its options SHALL be `resume` (continue the same worker session on the same model), `retry_fresh` (a fresh worker on the same model with the original task and the package's saved candidates) and `report_to_parent`; its fallback SHALL be `report_to_parent`.

Each work package SHALL receive at most one gate-initiated `resume` or `retry_fresh`; a later unexpected stop in the same package SHALL be reported to the parent without consulting the gate. The gate outcome and the resulting action (option, whether it was applied, the recovery task) SHALL be recorded in the trace and SHALL be idempotent per stopped task: a replay, duplicate event or restart SHALL NOT consult the gate again or start a second recovery, and an outcome recorded before a restart but not yet applied SHALL be applied once afterwards. An outcome SHALL NOT be applied to a run that has terminated or whose cancellation was requested. A recovery task SHALL carry the stopped task's dependency so the stopped attempt no longer blocks completion, and the parent's notice of the stop SHALL name the recovery task.

#### Scenario: Transient provider error
- **WHEN** a worker's final turn ends in a provider error before it delivered and the gate returns `resume` with confidence 0.9
- **THEN** the same worker session continues once on the same model and the parent is told which task continues the work

#### Scenario: Context unusable
- **WHEN** a worker's session still overflows after compaction and the gate returns `retry_fresh`
- **THEN** a fresh worker on the same model receives the original task and the package's saved candidates

#### Scenario: Gate unavailable
- **WHEN** the worker_stop gate times out or answers below its threshold
- **THEN** the stop is reported to the parent and no recovery starts

#### Scenario: Second stop in the same package
- **WHEN** the recovery task of a package also ends without delivering
- **THEN** the stop is reported to the parent without a gate call

#### Scenario: Parent cancels a worker
- **WHEN** the parent or user cancels a worker
- **THEN** the gate is not consulted

#### Scenario: Replay after restart
- **WHEN** the service restarts after the gate outcome was recorded
- **THEN** the gate is not consulted again and at most one recovery task exists for that stop

#### Scenario: State carries no free text
- **WHEN** the gate is consulted for a stopped worker whose task title and last output contain arbitrary text
- **THEN** the state sent to the decision model contains only the enumerated stop facts

### Requirement: Routing gate chooses a model tier for new work only
The `routing` gate SHALL be consulted only when a new work package is dispatched, with state {package kind in code | analysis | visual_review, estimated tokens, whether a large context is needed, whether host writes are expected}. Its options SHALL be `fast` and `strong`; its fallback SHALL be `strong`. It SHALL NOT be consulted for follow-ups, retries, dependent steps or any turn inside a worker's loop, and SHALL NOT be consulted when the allowed set has one model. As the one exception, when a continuation's previously used model is no longer in the effective allowed set or the model catalog, the gate SHALL be consulted once to re-route that package and the re-route reason SHALL be recorded; a continuation whose model is still available SHALL NOT consult the gate.

#### Scenario: Continuation model withdrawn
- **WHEN** a follow-up continues a work package whose model has been removed from the allowed set or catalog
- **THEN** the routing gate is consulted once for that package, the new model comes from the gate result or its `strong` fallback, and the trace records the re-route reason `model_unavailable`

#### Scenario: Single allowed model
- **WHEN** the allowed set contains one model
- **THEN** the gate is not called and that model is used

#### Scenario: Dependent step
- **WHEN** a step depends on the output of a package already routed to the strong tier
- **THEN** no routing call is made and the step uses the same model

### Requirement: Link purpose gate suggests a purpose for a new intent link
The `link_purpose` gate SHALL be consulted when a user creates an intent link, with state {source and target card kinds, titles, media types, existing links between them}. Its options SHALL be `reference`, `constraint`, `input_data`, `iterated_from`, `compare` and `unspecified`; its fallback SHALL be `unspecified`. The result SHALL be stored as a suggestion with provenance `decision_gate`; it SHALL become confirmed only by an explicit user action. A user change of a suggested purpose SHALL be recorded with the original suggestion for evaluation.

#### Scenario: Suggestion shown and overridden
- **WHEN** the gate suggests `reference` and the user changes it to `constraint`
- **THEN** the link stores purpose `constraint` with provenance `user`, and the evaluation record keeps `reference` as the rejected suggestion

#### Scenario: No confident suggestion
- **WHEN** the gate falls back
- **THEN** the link is created with purpose `unspecified` and the user is prompted to describe it
