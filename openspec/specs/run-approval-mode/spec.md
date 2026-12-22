# run-approval-mode Specification

## Purpose
How a run decides whether to wait for a person. Each run freezes an approval mode (ask or yolo). In yolo mode, validated working-set changes, paid generation within the run limit, and design questions proceed without blocking. Scope proposals carry the Rhino output that Grasshopper edits need.

## Requirements

### Requirement: Runs carry a frozen approval mode
A run input SHALL accept an optional `approvalMode` of `ask` or `yolo`; a missing value SHALL mean `ask`. The accepted value SHALL be frozen on the run and SHALL NOT change for that run through later draft edits, prompt text, conversation state or another run's mode. A continuation run SHALL use the mode of its own input. `approvalMode` SHALL only control whether the run waits for a person's confirmation. It SHALL NOT change execution routing, execution validation or the handling of uncertain execution effects defined by `recoverable-model-workflow`.

#### Scenario: Draft changed during a run
- **WHEN** a person switches the task area from YOLO to automatic while a YOLO run is running
- **THEN** the running run keeps `yolo` and the next submitted run uses `ask`

### Requirement: The execution-mode selector offers YOLO
The composer's execution-mode selector SHALL offer a fifth option, 「YOLO（自动确认）」. Selecting it SHALL set the task-area draft to automatic execution routing with `approvalMode` `yolo`. Selecting any other option SHALL set `approvalMode` to `ask`. The choice SHALL persist in the task-area draft like the execution preference.

#### Scenario: Selecting YOLO
- **WHEN** a person selects 「YOLO（自动确认）」 and sends a request
- **THEN** the run input carries `preference: 'auto'` and `approvalMode: 'yolo'`

### Requirement: YOLO accepts valid working-set changes without asking
In a `yolo` run, a working-set change proposed by the model that is not a no-op SHALL be applied without a `working_set` question, after the same validation as a person's acceptance (device ownership, cross-project authorization, current revision, roles). An accepted change SHALL be recorded atomically as an accepted proposal with basis `yolo`, the run, the tool call and the revision before and after. A change that fails validation SHALL grant nothing and SHALL be returned to the model as a tool error. Changes already authorized by the request text keep their existing basis.

#### Scenario: Scope expansion in YOLO
- **WHEN** the model proposes adding a GH document on an online, owned device in a `yolo` run
- **THEN** the working set advances one revision, no input is requested, and the audit records basis `yolo`

#### Scenario: Invalid target in YOLO
- **WHEN** the model proposes a target on a device the person does not own and has not authorized for this project
- **THEN** the working set is unchanged and the tool returns the validation error

### Requirement: YOLO accepts paid generation within the run limit
In a `yolo` run, a paid model generation that the request did not already authorize SHALL proceed without a cost question, with basis `yolo`. The limit of two paid generations per run and its transactional reservation SHALL remain.

#### Scenario: Third generation
- **WHEN** a `yolo` run requests a third paid generation
- **THEN** it is refused with `model_generation_limit`

### Requirement: YOLO design questions do not block the run
In a `yolo` run, `choice` and `text` questions from `aimo_request_input` SHALL be published as non-blocking (`blocking: false`) while the run stays running. A `choice` question SHALL state the assumed option: the model's `defaultOptionId`, or the first option when none is given. The tool SHALL return immediately with the deferred question ids and the assumptions. `target` questions SHALL still block. An answer that arrives while the run is running SHALL be delivered to the model exactly once, at the next turn, as an `aimo.input-answer` message. An answer after the run has ended SHALL be refused with `run_not_running`, and the client SHALL offer to continue from that run with the answer as the intent.

#### Scenario: Design choice while running
- **WHEN** the model asks for a louvre spacing with options 150 and 200 mm and default 150 in a `yolo` run
- **THEN** the run stays running, the card shows 150 mm as assumed, and the model continues with 150 mm

#### Scenario: Late answer
- **WHEN** the person selects 200 mm while the run is still running
- **THEN** the next model turn receives one `aimo.input-answer` message stating 200 mm

#### Scenario: Answer after completion
- **WHEN** the person answers after the run succeeded
- **THEN** the answer endpoint returns `run_not_running` and the card offers 「按此答案继续」

### Requirement: Scope proposals include the Rhino output that GH edits need
Before a working-set change is authorized, proposed or auto-accepted, each Grasshopper entry with role `edit` and no `outputTarget` SHALL be completed when exactly one currently observed relationship on the same device and host instance links its GH document to a Ready Rhino document. That Rhino document SHALL be set as the entry's `outputTarget`. It SHALL be added with role `output` if absent, or promoted to `output` if present as `read` or `reference`. Entries with an explicit `outputTarget`, or with zero or several matching relationships, SHALL be left unchanged. Completion SHALL be idempotent. The confirmation text SHALL name the output document when one is bound. Otherwise it SHALL read 「未指定（执行 Bake 前需确认）」. Execution-time output validation SHALL remain.

#### Scenario: GH edit with one associated Rhino document
- **WHEN** the model proposes editing a GH document associated with exactly one Ready Rhino document
- **THEN** the proposal shown or auto-accepted includes that Rhino document as output, and a later GH code execution needing Bake is not refused with `rhino_output_required`

#### Scenario: Ambiguous association
- **WHEN** the GH document has two observed Rhino relationships
- **THEN** the proposal is not completed and shows 「未指定（执行 Bake 前需确认）」
