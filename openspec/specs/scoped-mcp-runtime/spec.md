# scoped-mcp-runtime Specification

## Purpose

Provide MCP capabilities to the cloud-owned AiMo agent through cloud and local tool executors with explicit execution location, project authorization, isolated credentials and observable tool lifecycles, while retaining the existing authority for host effects and design evidence.

## Requirements

### Requirement: MCP capability is built in but connections are scoped
Both runtime locations SHALL support management and discovery of configured MCP servers. Tools SHALL become callable only after connection, explicit enablement and current scope authorization. Server identity SHALL include execution location and configuration owner; equal display names across devices SHALL NOT alias. Project-controlled configuration SHALL NOT silently grant additional server, path, network or host privileges. Unknown or unavailable services SHALL be visibly unavailable.

#### Scenario: Same server name on cloud and workstation
- **WHEN** cloud and device each define a server named files
- **THEN** the UI and invocation identify their different locations and credentials, and selecting one does not invoke the other

### Requirement: MCP transport does not bypass the runtime boundary
Stdio servers SHALL execute inside the authorized sandbox or as an explicitly managed trusted broker; arbitrary MCP commands SHALL NOT run on the cloud service host or unrestricted device account. HTTP connections SHALL use registered destinations and protected credentials for their execution location. Credentials and global user configurations SHALL NOT be copied into an untrusted project workspace. Local host calls SHALL use existing target authorization, execution identity and cancellation rules rather than replace Router transport.

#### Scenario: Workspace config adds a privileged host command
- **WHEN** a project MCP entry tries to launch an unrestricted host command
- **THEN** no such host process is started and the missing authorization is surfaced

### Requirement: MCP calls retain accountable outcomes and replay behavior
Tool discovery, schema validation, invocation, progress, cancellation and errors SHALL pass through the owning runtime's tool lifecycle. Current scope SHALL be rechecked immediately before effects. A call whose outcome is unknown after a transport failure SHALL NOT be silently replayed as a new mutating call. Large tool catalogs SHALL be discoverable without exposing every tool to every model turn. Connection settings requiring authentication SHALL show that requirement rather than fabricate an empty successful result.

#### Scenario: Connection drops after a mutating request
- **WHEN** a server connection is lost after a tool request was sent and no authoritative result exists
- **THEN** the invocation remains unresolved until reconciled or explicitly retried with known semantics

### Requirement: Cloud owns every model conversation
Model selection, conversation and provider access SHALL execute only in the cloud Durable runtime. Local tools SHALL receive operation inputs and return results, never a model profile, transcript or provider credentials. MCP sampling SHALL NOT create a local model loop or bypass the cloud owner.

#### Scenario: Local tool requests model access
- **WHEN** local project code or an MCP server requests a model conversation
- **THEN** the local executor cannot start or proxy an agent loop and the request is refused

### Requirement: Registered MCP references cross execution environments
Authorized public registration descriptors and tool schemas SHALL be discoverable by the same cloud Durable regardless of whether the server is cloud-owned or Connector-owned. Calls SHALL route to the registered execution location with current grant and revision checks. Registration propagation SHALL NOT copy secrets, grant a new workspace, alias another device or silently migrate a server. Missing devices and changed registrations SHALL be explicit.

#### Scenario: Cloud invokes a device registered MCP tool
- **WHEN** the current cloud task selects an authorized local MCP reference
- **THEN** the cloud dispatches a bounded tool operation to that Connector, records its identity/result in the same task and keeps its credentials at the original owner

### Requirement: Folder authorization does not silently expand MCP scope
Project folder authorization SHALL NOT enable a server, copy credentials or inherit another project's local MCP permissions. Cloud MCP selections still authorized for the project SHALL remain selected when its working folder is cleared or replaced. Local MCP references SHALL be revalidated against the confirmed project grant and server revision before being selectable or callable; unavailable selections SHALL be explained without exposing secrets.

#### Scenario: Replace a project folder
- **WHEN** the user changes the working folder while cloud and local MCP services are selected
- **THEN** authorized cloud selections remain, and local selections that do not apply to the new project grant are unavailable until explicitly resolved
