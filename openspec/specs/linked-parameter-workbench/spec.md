# linked-parameter-workbench Specification

## Purpose

将工作台对话中的真实任务、可调参数代码和模型成果连接成可以反复查看、修改、运行与追溯的画布工作流，使用户在重新打开项目后仍能取得精确的输入、输出版本和技术指标。

## Requirements

### Requirement: Conversation rounds retain readable execution evidence
The workbench SHALL group consecutive tool messages within a completed conversation round, preserve normal text and output navigation outside the collapsed group, and keep running, failed, cancelled, and input-required states understandable.

#### Scenario: A streaming round completes
- **WHEN** tool calls update and the round completes
- **THEN** each tool identity is shown once, completed consecutive tools collapse into a summary, and text and artifact links remain visible
- **AND** user expansion and history reading position survive subsequent updates

#### Scenario: A tool fails or the user is asked for input
- **WHEN** execution fails, is cancelled, or requires an answer
- **THEN** the workbench displays the state and required action without requiring inspection of raw tool payloads

### Requirement: Tasks and artifacts have persistent canvas navigation
The workbench SHALL allow a task to be pinned as a persistent canvas node, expose its authoritative status, connect its inputs and outputs, and navigate between nodes and their source tasks using stable identities.

#### Scenario: Reopen a task and its result
- **WHEN** the user pins a task, saves the board, and reopens the project
- **THEN** the task node remains and can open the correct conversation and exact result versions
- **AND** visible relation lines and navigation use saved provenance

#### Scenario: Follow a copied node link
- **WHEN** an authorized user opens a copied link or uses browser back and forward
- **THEN** the correct project, board, and card or task is restored
- **AND** missing or forbidden targets receive an explicit error without changing an unrelated node

#### Scenario: A pinned task completes in another conversation
- **WHEN** a pinned task finishes while the user is writing in another conversation
- **THEN** its canvas status refreshes from the service without switching the active conversation or overwriting the draft

### Requirement: Parameter programs persist editable versions
The workbench SHALL store declared parameter definitions and values together with immutable code or operation references and input bindings. Users SHALL be able to inspect code, edit bounded parameters, save a new version, restore defaults and inspect older versions.

#### Scenario: Save and reopen adjusted parameters
- **WHEN** the user changes valid values and saves
- **THEN** a new immutable program version is persisted, the canvas node references it, and reopening restores exactly those values
- **AND** the previous version remains available

#### Scenario: Invalid parameters or templates
- **WHEN** values violate declared types, bounds, enum choices or binding rules
- **THEN** saving or execution is rejected with a field-specific explanation and no host execution is dispatched

#### Scenario: AI produces reusable parameter code
- **WHEN** the AI publishes a declared parameter program
- **THEN** its template, initial values and runnable code are managed artifacts linked to the producing task and the program can be placed on the canvas

### Requirement: Explicit parameter execution freezes inputs and remains reconcilable
The system SHALL execute a saved parameter program only on an explicit run action, freeze its exact document and referenced inputs, and use the existing task ledger, target validation and executor channel.

#### Scenario: Run changed values
- **WHEN** a user explicitly runs a saved program against a selected target
- **THEN** the exact values deterministically form the code or operation, the run records those inputs, and resulting artifacts link back to that run and program
- **AND** changing the draft during execution cannot alter the accepted run

#### Scenario: Retry, cancel or recover an uncertain execution
- **WHEN** a submission is retried, cancelled or resumed after an unknown result
- **THEN** existing identities and execution evidence are reused, cancellation remains truthful, and an uncertain write is not dispatched again

### Requirement: Model artifacts provide interactive GLB and sourced metrics
The workbench SHALL display supported self-contained GLB artifacts interactively with orbit, zoom, framing and reset controls, alongside geometric information and supplied technical metrics carrying units and exact model identity.

#### Scenario: Inspect a model and its metrics
- **WHEN** the user opens a valid GLB with a matching metrics document
- **THEN** actual geometry is rendered and responds to camera controls, and supplied metrics show their values, units and source version
- **AND** absent domain metrics are marked as not provided

#### Scenario: Unsupported or unavailable model
- **WHEN** a model is malformed, exceeds the supported resource bound, contains unsupported external resources or cannot be loaded
- **THEN** the viewer explains the failure and keeps the original file accessible
- **AND** closing or switching the preview releases its rendering resources and prevents stale loads from replacing the current model
