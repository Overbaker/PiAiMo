# connector-local-agent Specification

## Purpose

Allow a cloud-owned AiMo task to delegate bounded work to an official coding-tool executor on a paired Connector, with locally granted workspaces, real process isolation, recoverable identity and evidence that preserves the project's existing design acceptance authority.

## Requirements

### Requirement: Local workspace grants remain local authority
The device owner SHALL grant canonical workspace roots through local confirmation, initiated from a project Files panel, and SHALL be able to revoke them. Each grant SHALL bind the authorizing cloud principal, project, device and local operating-system owner; project membership or knowing an opaque grant identity alone SHALL NOT authorize another member or project. Each grant SHALL have an opaque identity, revision and read-only or read-write permission. The Web SHALL be allowed to request a local selection prompt, but neither the Web nor agents SHALL grant an arbitrary host path or bypass local consent. Agents SHALL NOT initiate permission prompts. Raw canonical paths SHALL remain on the device; Cloud receives only scoped identifiers and user-visible metadata. Admission and result publication SHALL revalidate owner, project/device authorization, grant revision and canonical root. Connector credentials, runtime installation and their ancestor roots SHALL NOT be exposed as workspaces. Aliases and reparse points SHALL NOT expand the grant.

#### Scenario: Remote path is not a grant
- **WHEN** a remote request supplies a filesystem path instead of a current workspace grant
- **THEN** it is rejected without starting a worker

#### Scenario: Grant is revoked during work
- **WHEN** the owner revokes the active workspace grant
- **THEN** new operations and outputs are refused and the sandbox is stopped with a recorded outcome

### Requirement: Cloud selected tool execution is isolated and capability is truthful
The runtime SHALL execute explicit cloud-selected coding tools and MCP subprocesses inside an operating-system isolation boundary. It SHALL NOT run an agent loop, maintain a model conversation or initiate model requests. Only the granted workspace, private task state/scratch and required read-only runtime files SHALL be exposed. Host account files, Connector credentials, host process control and runtime daemon access SHALL remain outside. Missing or unverified isolation SHALL return unavailable and SHALL NOT launch an unrestricted process. Host integration SHALL pass through the authorized AiMo broker.

#### Scenario: Sandbox backend is absent
- **WHEN** the user selects a device without an available verified isolation backend
- **THEN** the runtime is shown as unavailable and no ordinary Pi process is launched as a fallback

#### Scenario: Child process tries to leave the workspace
- **WHEN** a child command attempts to access an ungranted host path
- **THEN** the isolation boundary rejects it independently of the language model's tool choice

### Requirement: Delegation has frozen identity and recoverable lifecycle
A local job SHALL bind parent run, principal, project, device, workspace grant revision, selected host scope, design basis digest, runtime version, cloud Durable task/call identity and tool policy. Duplicate submission with the same request identity and content SHALL reuse one job; changed content SHALL conflict. Status, ordered progress, cancellation and results SHALL be remotely available through the same cloud Durable task. Tool-command acknowledgement SHALL NOT mean completion. Restart or disconnect SHALL preserve settled facts and SHALL NOT blindly repeat side effects. Device offline state SHALL NOT prevent unrelated cloud conversation work. Every job state the Connector reports SHALL fit the job contract and message limit: an oversized or invalid result SHALL be reduced to a bounded form that keeps the observed phase and outcome, with the full observation retained on the device for its owner. A command the Connector refuses SHALL settle the cloud caller immediately. A job that can never report a terminal state, or that remains unsettled well past its scope deadline, SHALL become terminal with outcome unknown and a stated reason, never success and never a repeated execution.

#### Scenario: Reconnect after a lost acknowledgement
- **WHEN** the same accepted local-job request is replayed after reconnect
- **THEN** the same job and recorded events are returned without a second tool execution

#### Scenario: Cancellation while a tool is running
- **WHEN** an active tool operation is cancelled
- **THEN** no follow-up work is started, active work is aborted and actual termination is observed before cancellation is reported as complete

#### Scenario: Shell output larger than the job contract
- **WHEN** a PowerShell operation finishes with output beyond the job contract's string limit
- **THEN** the cloud receives a terminal job in one reply, with the model-visible text intact and the full output kept on the device

#### Scenario: Result the Connector cannot send
- **WHEN** the Connector refuses to send a journaled job state
- **THEN** the cloud call settles at once and the job becomes terminal unknown, and the operation is not executed again

### Requirement: Local success does not confer design acceptance
The local runtime SHALL return task outcome, bounded readable summary, runtime/scope identity and immutable output/evidence references. It SHALL NOT set project criterion verdicts or adoption. Outputs SHALL be authorized and verified by the existing cloud evidence boundary before serving as proof; changed source, target generation or definition SHALL invalidate applicability. A completed local task without measurement evidence SHALL leave numeric conditions unknown.

#### Scenario: Agent claims FAR passed without measuring
- **WHEN** a local tool returns a successful text answer claiming a criterion passed but supplies no admissible evidence
- **THEN** the job result remains inspectable but the criterion is not marked satisfied

### Requirement: Official runtime updates are pinned and reversible
The installation SHALL identify the official package version and immutable runtime artifact. An update SHALL be validated for the supported control and sandbox contract before activation. New jobs SHALL use the activated version while existing jobs retain their version. Updates SHALL preserve private state and permit selecting the last verified runtime. Unsupported or changed protocol SHALL fail explicitly rather than silently change completion or permission behavior.

#### Scenario: Runtime changes during a task
- **WHEN** a newer validated Pi runtime is activated while a job is running
- **THEN** the active job remains pinned and a subsequent job uses the new version

### Requirement: One cloud Durable owns conversation and takeover
All agent loops, conversation history, model selection and model-provider communication SHALL belong to the cloud Durable runtime. Local execution SHALL consume explicit tool operations without prompt, model profile or conversation state. The user SHALL retain control of the same cloud task across device disconnect, cancellation, reconciliation and continuation. Unresolved physical effects SHALL NOT be silently replayed or relocated when taking over. Device-only data or unavailable MCP SHALL remain explicit execution constraints.

#### Scenario: Local device reconnects after cloud takeover
- **WHEN** control continues in the same cloud conversation while a local tool result is uncertain
- **THEN** the cloud queries or cancels the original call identity and does not start a replacement mutating call merely because the device reconnected

#### Scenario: Old local runtime requests a model
- **WHEN** an old local agent or MCP peer attempts to start or forward an LLM conversation through the removed model callback
- **THEN** the request is rejected and no local agent loop or model-provider exchange is started

### Requirement: Project authorization requests are durable and user initiated
A folder authorization request SHALL bind an authenticated user action, principal, project, device, current authenticated device connection, requested permission, expiry and stable request identity. The local prompt SHALL display the bound project and access level. Identity and authorization SHALL be rechecked before local persistence and project attachment. Duplicate requests with identical content SHALL return the same pending or terminal result without duplicate prompts or grants; changed content SHALL conflict. Cancellation, expiry and access revocation SHALL prevent a late confirmation from becoming usable permission. No long-lived credential SHALL be exposed to the browser or prompt payload.

#### Scenario: Reconnect during confirmation
- **WHEN** the same request is queried after a transport interruption or process restart
- **THEN** the original durable receipt is reconciled, an old connection cannot supply a new confirmation, and a second grant is not created

#### Scenario: Late confirmation after access removal
- **WHEN** project access, device ownership or the request expires or is revoked while the prompt is open
- **THEN** its confirmation cannot authorize new operations or attach a usable folder to that project

#### Scenario: Same request with changed project
- **WHEN** a request identity is replayed with another project or permission
- **THEN** it is rejected rather than reinterpreted as a new authorization

### Requirement: Project grant migration never broadens authority
Existing grants without project ownership SHALL NOT be automatically enumerated or accepted as grants in every project. Reuse for new work SHALL require local project confirmation. Accepted legacy jobs SHALL retain only their already-frozen scope for bounded completion or reconciliation, with revocation still effective; their receipts SHALL NOT authorize new jobs. Folder replacement SHALL affect future submissions only. Revoking a project grant SHALL refuse new operations and outputs under that grant and stop active dependent tools with truthful outcomes, without revoking independent grants for the same path in other projects.

#### Scenario: A legacy directory is discovered
- **WHEN** an upgraded Connector reads a grant without project ownership
- **THEN** it remains unavailable for new project work until explicitly confirmed for that project and is not copied into all project inventories

#### Scenario: Replace versus revoke a working folder
- **WHEN** the user replaces the default while a job is running and later explicitly revokes the old grant
- **THEN** replacement alone does not retarget the job, while revocation stops dependent work and preserves its actual outcome

#### Scenario: Revoke while the computer is offline
- **WHEN** the user revokes a project folder while its device cannot receive the request
- **THEN** Cloud immediately refuses new admissions and publication under that grant, and the UI reports pending device confirmation rather than claiming active local effects have already stopped

### Requirement: Local tool calls return their result like Pi's own tools
Starting a local operation SHALL return the settled job, including its result, once the operation finishes, waiting no longer than the operation's own timeout plus a short grace for shells, a short bound for other operations, and the scope deadline. A job still running at that point SHALL be returned as running so the agent can wait for its result again, look at its status or cancel it. Status SHALL answer immediately. Aborting the calling cloud task SHALL stop the wait without cancelling the job.

#### Scenario: Short operation in one call
- **WHEN** the agent starts a read that finishes in two seconds
- **THEN** the same call returns the terminal job with the file content

#### Scenario: Long shell command
- **WHEN** a shell command with a 900-second timeout is still running after the call's wait
- **THEN** the call returns the running job and a later result call returns its final result

### Requirement: Local tool set matches Pi's file tools
The Connector SHALL offer Pi's read, write, edit, bash or PowerShell, grep, find and ls tools with Pi's own parameters, relative to the granted workspace. grep, find and ls SHALL be read-only kinds. Tools that need a helper binary SHALL use one shipped with the runtime, SHALL NOT download at run time, and SHALL be advertised only when that binary is present.

#### Scenario: Search inside a granted folder
- **WHEN** the agent runs grep for a pattern in a read-only granted workspace
- **THEN** matches are returned without any network access from the sandbox

### Requirement: Local concurrency follows Pi
Independent local operations SHALL run concurrently up to a configurable per-device limit with a high default; operations beyond the limit SHALL wait for a slot instead of being refused. Mutations of the same file SHALL apply one at a time in admission order; no other operation SHALL be excluded by another job in the same workspace. Waiting operations SHALL honour cancellation, deadline expiry, grant revocation and Connector restart.

#### Scenario: Two writes to different files
- **WHEN** the agent issues two writes to different files in the same workspace together
- **THEN** both run without a busy refusal

#### Scenario: Two edits to the same file
- **WHEN** two edits to one file are issued together
- **THEN** the second applies after the first has finished
