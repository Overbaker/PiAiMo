# execution-workspace-selection Specification

## Purpose

Let designers authorize project-specific folders and exact files from the project Files panel, with local user consent, independently scoped permissions, preserved drafts and truthful availability throughout task execution.

## Requirements

### Requirement: Location workspace and host document are separate selections
The project Files panel SHALL display folders authorized for the current principal and project, their access permissions and availability, and the existing exact Rhino/GH working-set target. Execution location SHALL be derived from the selected folder or file identity without a cloud/local environment selector. Technical grant revisions and sandbox details SHALL NOT be required in the ordinary authorization flow. Selecting a directory SHALL NOT select a host document or authorize host writes. Selecting a Rhino document SHALL NOT grant filesystem access. Unavailable selections SHALL remain visible with a reason instead of silently switching to another folder or active document.

#### Scenario: Two Rhino documents have the same name
- **WHEN** two observed host instances contain identically named documents
- **THEN** the selected device, instance and document identity determine execution rather than the name or active window

#### Scenario: Device goes offline while composing
- **WHEN** a selected local device disconnects before submission
- **THEN** the draft and selection remain, operations requiring that folder are unavailable, ordinary cloud conversation remains available, and no other folder is silently substituted

### Requirement: Accepted context is frozen and visible
Submission SHALL freeze execution location, workspace grant revision, selected tool policy, exact host scope and applicable design basis. Later UI edits SHALL apply to new work and SHALL NOT retarget accepted steps. The ordinary Files panel SHALL show user-actionable folder/file availability and permissions; runtime/sandbox details SHALL be reserved for diagnostics. Task history SHALL retain the frozen scope and returned evidence for inspection. Successful worker completion SHALL remain distinct from verified design delivery.

#### Scenario: User changes the folder after acceptance
- **WHEN** the user selects a second authorized directory while a local job is active
- **THEN** the running job retains the original directory and only a subsequent submission uses the new grant

### Requirement: Tool selection exposes location and authorization
The Web SHALL retain MCP selection with server names, availability and actionable connection/authentication status. Origin details SHALL be available when needed to distinguish identical names without requiring an execution environment choice. It SHALL enable selection only within the current account, project and workspace policy. Credential values and unrestricted executable configuration SHALL not be revealed through this listing. Switching panels or refreshing tool status SHALL preserve unsaved user input.

#### Scenario: MCP requires authentication
- **WHEN** an enabled server cannot authenticate
- **THEN** its status explains the missing connection and its tools are not advertised as callable

### Requirement: Workspace selection never moves the conversation owner
The interface SHALL keep the same cloud conversation when project folders or MCP selections change and SHALL NOT require the user to configure agent runtime location. Choosing a local directory or MCP server SHALL preserve the same cloud-owned conversation and agent loop. Offline local tools SHALL not imply that the conversation has moved to a local agent.

#### Scenario: Local workspace is selected
- **WHEN** the user selects a Connector workspace
- **THEN** the same conversation remains active without a new conversation or execution-environment configuration prompt

### Requirement: Folder authorization starts in the current project
The Files panel SHALL offer Add folder, permission selection, replacement and revocation within the current project. The device owner SHALL confirm the project, folder and read-only or read-write access in a local interactive prompt before authorization takes effect. Read-only SHALL be the initial permission. The user SHALL NOT need to configure project folders in Launcher or invoke a CLI. Folder authorization SHALL NOT imply upload, synchronization, host-document selection or MCP enablement.

#### Scenario: First folder for a project
- **WHEN** the user clicks Add folder in project A and confirms a folder and permission on the connected computer
- **THEN** that project shows the confirmed folder and permission only after the authorization receipt and project binding are reconciled

#### Scenario: Cancel the native prompt
- **WHEN** the user cancels selection or declines permission
- **THEN** no grant or project binding is created and the prior folder, file selections and draft remain unchanged

### Requirement: Project folders are independent across projects and users
Folder lists and defaults SHALL be scoped to the authorizing principal and project, with device and grant identity retained. A project SHALL support multiple authorized folders with one active working folder per task-area submission. New task areas SHALL inherit the project default as a draft selection; changing the default SHALL NOT overwrite existing explicit selections or accepted work. The same physical folder in a second project SHALL require separate confirmation and an independent grant. Project collaborators SHALL NOT inherit another member's private device permission.

#### Scenario: Switch between projects
- **WHEN** the user authorizes folder A for project A, opens project B, and later returns to A
- **THEN** B does not enumerate or inherit A's folders, and A retains its own binding after refresh

#### Scenario: Two projects use the same path
- **WHEN** the same owner separately confirms the same folder for projects A and B, then revokes A's grant
- **THEN** A loses that access while B's grant and permission remain independent

#### Scenario: User changes projects while choosing a folder
- **WHEN** a selection request started in A completes after the browser has navigated to B
- **THEN** its receipt can update only the original authorized project A and cannot replace B's selection

### Requirement: File authorization has truthful unavailable and recovery states
The panel SHALL distinguish no folder, awaiting local confirmation, cancelled, expired, unavailable device, unsupported Connector, and reconciling confirmation. Folder selection capability SHALL be independent of coding-tool sandbox availability. An unavailable runtime SHALL NOT prevent granting a folder, but operations requiring that runtime SHALL remain unavailable. A remote computer's prompt SHALL be identified as appearing on that computer; missing interactive sessions SHALL fail explicitly without delayed surprise dialogs. Single-file authorization and cloud conversation SHALL remain usable where independently supported.

#### Scenario: Old Connector
- **WHEN** the connected Connector does not support project folder authorization
- **THEN** Add folder is unavailable with an update action, the draft remains intact, and no instruction claims Launcher has a project folder configuration screen

#### Scenario: Permission granted but sandbox missing
- **WHEN** the owner confirms a folder on a compatible computer whose coding-tool sandbox is unavailable
- **THEN** the folder can be saved while dependent tools remain unavailable without showing an execution-environment selector

#### Scenario: Confirmation response lost
- **WHEN** local confirmation may have succeeded but its response is lost
- **THEN** the panel reconciles the original request without opening another dialog or claiming permission is saved prematurely

### Requirement: A typed folder path only locates a consent candidate
The project Files panel SHALL accept an optional user-entered folder path alongside native browsing. The hint SHALL refer to the selected computer, remain untrusted, and only initialize a locally validated candidate; it SHALL NOT grant access or skip local project and permission confirmation. A cancelled or invalid hint SHALL preserve the draft. Canonical paths SHALL stay device-local, and plaintext hints SHALL NOT be persisted in Cloud request records or logs.

#### Scenario: Paste a folder path
- **WHEN** the user enters a valid absolute path and clicks Add folder
- **THEN** the selected computer opens that candidate for local confirmation and only the confirmed project-scoped grant is saved

#### Scenario: Invalid or protected path
- **WHEN** the hint points outside allowed filesystem policy or no longer exists
- **THEN** no grant is issued, the user receives an actionable error, and browsing or correcting the path remains available

#### Scenario: Retry an uncertain hinted request
- **WHEN** the user retries after the first hinted request may have been delivered
- **THEN** the same identity and hint digest are reconciled without a second grant, and changed hint content conflicts
