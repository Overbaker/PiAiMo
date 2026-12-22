# run-context-economy Specification

## Purpose
Keeping the parent session's context small and current. Parent compaction uses a configured fast model with a bounded fallback. Discovery results carry exactly one operation catalog and no assembly inventory. Unchanged catalogs are not resent within a context epoch. Preflight names the available operations, and unobserved names come with close matches.

## Requirements

### Requirement: Parent compaction uses a configured fast model with bounded fallback
The parent Pi session SHALL summarize compactions (manual, threshold and overflow) with the model named by `AIMO_COMPACTION_MODEL` (default `openai-codex/gpt-6-luna`) at the thinking level `AIMO_COMPACTION_THINKING` (default `medium`), without changing the parent session's model or thinking level. When that model is absent from the runtime catalog, has no credentials, cannot hold the prepared content (estimated tokens greater than its `contextWindow` minus 16384), fails, or does not finish within 180 seconds, the session SHALL fall back to Pi's default compaction. When the parent run is cancelled, no further summarization request SHALL be started. `AIMO_COMPACTION_MODEL=parent` SHALL disable the override. Invalid configuration SHALL log one warning at startup and use the defaults. Worker sessions are out of scope.

#### Scenario: Threshold compaction on the fast model
- **WHEN** the parent context crosses the compaction threshold and the configured model is available
- **THEN** the compaction entry is produced by that model at the configured thinking level
- **AND** the parent's next turn still uses the parent model and thinking level

#### Scenario: Fast model fails
- **WHEN** the configured model returns an error or times out after 180 seconds
- **THEN** Pi's default compaction runs once and the session continues

#### Scenario: Cancellation during compaction
- **WHEN** the run is cancelled while the fast summarization is in flight
- **THEN** compaction is cancelled and no fallback request is sent

### Requirement: Compaction bookkeeping survives repeated fast compactions
Each compaction SHALL preserve Pi's retained-entry boundary (`firstKeptEntryId`) and `tokensBefore`. File history (`readFiles`, `modifiedFiles`) recorded by earlier AiMo compactions SHALL carry into every later compaction, custom or default. Summarization usage SHALL be recorded once per model call with the actual model, thinking level, duration and whether a fallback occurred, separately from parent turns.

#### Scenario: Two consecutive fast compactions
- **WHEN** the session compacts twice through the fast model after reading files A and B
- **THEN** the second compaction's details list both A and B

### Requirement: Discovery results keep one operation catalog and no assembly inventory
The model-facing result of `aimo_discover` and `aimo_inspect_target` SHALL contain every distinct operation summary of the observed catalogs at least once, regardless of whether the underlying discovery objects share references. It SHALL NOT contain `runtimeEnvironments[].assemblies`. Each runtime environment SHALL keep its host instance, runtime, version and completeness, plus `assemblyCount` when an assembly list was reported. The projection SHALL NOT mutate the discovery data that the server uses for validation.

#### Scenario: Focused target on a single-device account
- **WHEN** `targetDiscovery` and `observations[0]` share one capabilities object with 45 operations
- **THEN** the result lists the 45 operation summaries once, and the other side carries the `operationsSameAs` pointer

#### Scenario: Server-side consumers
- **WHEN** a design-workflow executor reads runtime assemblies after a discovery call
- **THEN** it still receives the full assembly list

### Requirement: Unchanged catalogs are not resent within one context epoch
Within one context epoch, after a full catalog for a device and target has been returned successfully, a later discovery of the same device and target with the same `catalogHash` SHALL return a `catalogUnchanged` pointer instead of the operation list. Targets, availability, completeness, `executionSchema` and `executionSelection` SHALL always be returned. The context epoch SHALL advance when the session is created, when a continuation branch starts and after every completed compaction. A failed discovery call or the preflight name list SHALL NOT count as delivery. The tool parameter `fullCatalog: true` SHALL force a full result.

#### Scenario: Repeated discovery with new operation names
- **WHEN** the model calls `aimo_discover` twice for the same target with different `operationNames` and the catalog is unchanged
- **THEN** the second result carries `catalogUnchanged` with the catalog hash and the exact schemas for the newly selected names

#### Scenario: After compaction
- **WHEN** a compaction completes between two discovery calls
- **THEN** the second call returns the full catalog again

### Requirement: Preflight names the available operations within its budget
The preflight message SHALL list the observed operation names per device, sorted and deduplicated, without schemas or descriptions. It SHALL stay at or below 4000 characters. Names that do not fit SHALL be replaced by one `+N more: call aimo_discover` marker per device. The existing sections SHALL keep their priority over the name list.

#### Scenario: Large catalog
- **WHEN** a device advertises more operation names than fit the remaining budget
- **THEN** the preflight lists a sorted prefix of names and states how many were omitted

### Requirement: Unobserved operation names come with close catalog matches
When a discovery result lists unobserved operation names, it SHALL suggest, for each such name, up to three operation names from the observed catalog that apply to the target. Suggestions SHALL be ordered by the number of shared underscore-separated tokens (a shared verb token counts one extra), then by edit distance, then by name. Each SHALL be within half the requested name's length, or within 0.6 of it when it shares the verb token.

#### Scenario: Guessed capture name
- **WHEN** the model requests `gh_capture_canvas` on a Grasshopper document whose catalog has `gh_capture_preview`
- **THEN** the result lists `gh_capture_canvas` as unobserved and suggests `gh_capture_preview` first

### Requirement: Visual review can be recorded blocked when no capture operation exists
`aimo_visual_review` SHALL accept `decision: 'blocked'` without a preview reference when it gives a next action and the current catalog observes no applicable capture operation for the target. Such an item SHALL count as a visual evidence acquisition blocker at completion, and completion SHALL fail with `visual_evidence_blocked` instead of `visual_review_required`. When an applicable capture operation is observed, a blocked review SHALL still require a read preview.

#### Scenario: No capture operation on the target
- **WHEN** the model records a blocked review without a preview and the target's catalog has no capture operation
- **THEN** the review is stored, and completion reports `visual_evidence_blocked` with the recorded blocker

#### Scenario: Capture exists but was not used
- **WHEN** the model records a blocked review without a preview while `gh_capture_preview` is observed for the target
- **THEN** the review is refused with `visual_review_incomplete`
