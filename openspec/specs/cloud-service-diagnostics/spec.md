# cloud-service-diagnostics Specification

## Purpose
云端会话服务的故障归因与模型用量遥测：任何 5xx 级故障都能凭 `traceId` 回查到服务端原因而不泄露请求体或凭据；每轮模型调用的用量含缓存命中比例，使成本异常可被发现。

## Requirements

### Requirement: Internal faults are attributable by traceId
The service SHALL record every response with status 500 or higher together with its `traceId`, route operation, resource identity, actor kind and the sanitized fault class and message, before the response is sent. The record SHALL NOT contain request bodies, upload content, cookies, bearer tokens or upload tickets. The public `ApiError` SHALL keep its existing generic message and SHALL carry the same `traceId`. An operator SHALL be able to locate the fault record from a `traceId` seen by a user, a Connector or the model.

#### Scenario: Upload content request fails unexpectedly
- **WHEN** receiving uploaded content throws an error that is not a published protocol error
- **THEN** the client receives `internal_error` with a `traceId`
- **AND** the service log contains one record for that `traceId` naming the upload route, the upload identity and the fault class, without any uploaded bytes or ticket secret

#### Scenario: Connector reports a failed upload to the model
- **WHEN** a Connector output upload fails with an HTTP status from the service
- **THEN** the execution error presented to the model carries the service `traceId` and refers to the trace, not to unspecified "service diagnostics"

#### Scenario: Published protocol errors are not double-logged as faults
- **WHEN** a request fails with a published 4xx error such as `artifact_forbidden`
- **THEN** no internal-fault record is produced for it

### Requirement: Model usage telemetry exposes cache effectiveness
For every model turn the service SHALL retain, per run, the billed input tokens, cache-read tokens, output tokens and cost as reported by the provider, and SHALL expose per-run totals and the cache-read ratio in the run's public observation record. A ratio that stays below a configured threshold across a configured number of consecutive turns SHALL be surfaced as a run warning without stopping the run.

#### Scenario: Cache never grows with the conversation
- **WHEN** ten consecutive turns report the same cache-read token count while billed input grows
- **THEN** the run observation shows the flat cache-read series and a low-cache warning is visible to operators

#### Scenario: Telemetry does not change model behaviour
- **WHEN** the warning is raised
- **THEN** no prompt, tool result or continuation decision is altered by it

### Requirement: Conversation performance is verifiable without exposing prompts
The service SHALL preserve stable reusable request prefixes for unchanged model instructions, tool capabilities and history. Diagnostic evidence SHALL distinguish model time, discovery, host execution, reconciliation and user-input waits using counts, durations and non-content fingerprints. Cached and uncached usage SHALL be validated with a real model; a flat provider cache SHALL NOT be reported as fixed based only on local tests.

#### Scenario: Growing history with unchanged capability selection
- **WHEN** consecutive model turns add tool results without changing instructions or selected capabilities
- **THEN** previously supplied request content remains an identical prefix except where an explicit authorization revocation requires removal
- **AND** retained diagnostics can identify prefix changes without containing user content or secrets

#### Scenario: Web acceptance delivers a model
- **WHEN** the repaired facade workflow is tested through the browser and real host
- **THEN** its evidence reports cache usage, preparation and execution durations, todo and discovery counts, clarification count, actual model changes, current preview and downloadable output
- **AND** unavailable or failed criteria remain explicitly unverified

### Requirement: Turn density and role split are measurable per run
For each run the service SHALL derive, from the existing request-correlated trace and without an additional model call, the following cooperation metrics: the number of tool-bearing model requests; the share carrying exactly one call; the longest and total count of consecutive single-call chains of the same batchable tool; model time attributed to decision-shaped versus generation-shaped calls; model time spent on delegation control and result queries; the number of polling turns; and the number of unexplained direct generations. These metrics SHALL be exposed with the run's existing economy summary, SHALL be computable offline from a persisted run record, and SHALL NOT include prompt or tool payload text. They SHALL be produced for every runtime, including Durable runs, from the parent's recorded model turns and tool results, counting each recorded turn once.

#### Scenario: Run with mostly single-call turns
- **WHEN** a completed run has 41 tool-bearing requests of which 37 carried one call
- **THEN** its cooperation metrics report a single-call share of 90 percent and list each same-tool chain with its length

#### Scenario: Offline recomputation
- **WHEN** the metrics are recomputed from the persisted run record after the service restarts
- **THEN** the values match those reported while the run was live

#### Scenario: Delegation overhead attributed
- **WHEN** a run delegates once and issues three result queries of which two return nothing new
- **THEN** the metrics attribute the delegation, control and query turns to delegation overhead and report two polling turns

#### Scenario: Durable run economy
- **WHEN** a Durable run finishes after 50 parent model turns
- **THEN** its economy reports 50 model turns with the token and cache totals of those turns, and replaying its projection does not change them

### Requirement: Orchestration traces correlate decisions with actual routing work
Authorized diagnostics SHALL correlate model requests, tool calls, capability refreshes, discovery work, execution waits and recovery observations within a run. Each discovery observation SHALL report its trigger, parent event, relevant target and catalog identity, reuse or invalidation reason, and measured interval. All exposed tools SHALL have an attributable category, including parameter program creation. Diagnostics SHALL distinguish overlapping timing layers and missing historical detail.

#### Scenario: Tool triggers an implicit refresh
- **WHEN** a tool completion causes an additional capability discovery request
- **THEN** the trace links that discovery to the tool and refresh trigger separately from any explicit discovery call

#### Scenario: Wait includes transfer recovery
- **WHEN** host execution succeeds but artifact transfer remains incomplete
- **THEN** the trace retains the original execution identity and separates observed transfer or recovery waiting from host work

#### Scenario: Historical aggregate-only discovery
- **WHEN** a historical run retains only discovery counts and duration totals
- **THEN** export marks individual triggers and intervals as unavailable rather than reconstructing them as facts

#### Scenario: Parameter program tool
- **WHEN** the parent creates a parameter program
- **THEN** its metrics identify that tool rather than classifying it as unregistered

### Requirement: Request fingerprint coverage is explicit
Cache diagnostics SHALL report available request fingerprint observations against expected requests, including dropped or unsupported observations. A partial sample SHALL NOT be presented as evidence of unchanged headers or tool surfaces across the whole run. Cache token usage and capability discovery reuse SHALL remain separate measurements.

#### Scenario: One fingerprint for many model turns
- **WHEN** only one of multiple expected model request fingerprints is retained
- **THEN** diagnostics show partial coverage and do not claim whole-run header stability from zero observed changes

#### Scenario: Fully observed surface transition
- **WHEN** complete request observations include a changed tool surface
- **THEN** diagnostics attribute the change to its request and related refresh event while reporting cached and uncached usage separately

#### Scenario: Observation dropped
- **WHEN** a bounded diagnostic buffer drops a request observation
- **THEN** the run records the coverage loss without retaining credentials or copying large binary artifacts

### Requirement: Task traces explain semantic progress and composed tool work
Recorded task traces SHALL correlate retained model requests, tool calls, routing observations and composed stages with the step, execution and versioned evidence references supplied by those observations. Instrumented composed stages SHALL expose their recorded outcomes and timings separately from the model-facing tool call. Recorded reasons SHALL remain concise observable facts without requiring hidden model reasoning. Missing samples, semantic links and stage coverage SHALL remain explicit; retained traces do not establish complete capture-to-recovery coverage.

#### Scenario: One investigation contains several backend reads
- **WHEN** a composed investigation returns one model-visible result
- **THEN** diagnostics show one model tool action, its backend work, evidence coverage and stage timings rather than claiming the backend work disappeared

#### Scenario: Missing request samples
- **WHEN** only a subset of model requests or route spans were retained
- **THEN** the report states its expected and observed coverage and does not interpret missing spans as no switching or no overhead
