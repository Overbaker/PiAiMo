# conversation-working-set Specification

## Purpose
Provide a user-controlled, revisioned set of related files and live documents for an ongoing conversation, so automatic routing and Rhino/Grasshopper coordination remain understandable and execution targets remain verifiable.

## Requirements

### Requirement: Working set separates context from modification authority
The service SHALL retain conversation working-set entries with exact resource identity, role, permitted use, provenance and revision. Reference artifacts SHALL retain immutable versions. Adding context or observing a device SHALL NOT by itself authorize document modifications. Paths and display names SHALL NOT substitute for live document identity.

#### Scenario: Reference and output have different permissions
- **WHEN** a task uses a reference image, a read-only Rhino site document, an editable GH document and a Rhino output document
- **THEN** all four roles are visible and dispatch rejects writes to the reference-only entries

#### Scenario: Legacy single target
- **WHEN** an existing conversation has a selected target but no working set
- **THEN** migration preserves its identity and existing authorized scope without granting writes to sibling documents or the entire device

### Requirement: Automatic routing remains inside confirmed scope
The service SHALL offer automatic routing within confirmed working-set permissions and a fixed-working-set mode. The model SHALL be able to propose additions, removals and role changes. An explicit unambiguous user instruction SHALL count as authorization for its stated scope; ambiguity, expanded modification scope and changed delivery medium SHALL require a user decision before dependent execution. Rejected proposals SHALL NOT change effective permissions.

#### Scenario: Authorized GH to Rhino workflow
- **WHEN** a confirmed task edits GH A and outputs to Rhino B
- **THEN** successive steps can route between A and B without repetitive confirmation

#### Scenario: Ambiguous unnamed GH documents
- **WHEN** several current GH documents match the requested target
- **THEN** the service presents identifiable candidates and waits for a choice before modifying one

#### Scenario: GH output must remain parametric
- **WHEN** the user requests a GH result and the model proposes only static Rhino geometry
- **THEN** the delivery change requires confirmation and is not treated as an equivalent successful route

### Requirement: Working set changes affect future dispatch only
Users SHALL be able to change the working set during an active task. Updates and clarification answers SHALL check the current revision atomically. Every execution SHALL retain its target and effective working-set revision before dispatch. Continuations SHALL retain the same task and working set; pending dependent work SHALL revalidate against accepted changes. Unknown execution effects SHALL require reconciliation before new execution as required by multi-target orchestration.

#### Scenario: Remove a document during execution
- **WHEN** the user removes A while an execution for A is already dispatched
- **THEN** the UI explains the in-flight execution remains on A, new dispatches to A are blocked, and its original result and retry identity remain intact

#### Scenario: Answer an obsolete proposal
- **WHEN** the user answers a proposal created for an older working-set revision
- **THEN** the service rejects the stale answer without changing the working set or dispatching work

#### Scenario: Continuous model work
- **WHEN** the model continues across several turns or changes focus within the confirmed set
- **THEN** the remaining task, roles and target history survive without starting a replacement task or silently expanding permissions

### Requirement: Rhino launched Grasshopper inherits an evidenced relationship
The system SHALL represent GH host-instance membership separately from document association and output destination. GH newly created through Rhino A SHALL default to the evidenced originating Rhino document A. Existing observed associations SHALL be preserved. Unsaved documents SHALL support runtime association; persistent association SHALL be established only when supported and verified. Window focus changes SHALL NOT redirect confirmed work. A single Rhino document SHALL support multiple associated GH documents.

#### Scenario: New unsaved Rhino and GH pair
- **WHEN** the user requests a new Rhino and GH pair
- **THEN** creation follows observed capabilities, successful host evidence supplies both actual identities and their relationship, and the pair is usable without mandatory saving

#### Scenario: GH was already open
- **WHEN** Rhino A activates a GH environment containing several existing documents
- **THEN** existing associations remain intact and activation alone does not grant permission to edit all those documents

#### Scenario: Association evidence unavailable
- **WHEN** an older host reports only process membership or the original document has closed
- **THEN** document association is shown as unverified or unavailable, and the system does not infer it from a matching filename or silently select another document

### Requirement: Explicit named editing instructions establish minimal scope
A direct user instruction to apply changes within an unambiguously named discovered document SHALL establish that document's edit authority without requiring the user to repeat the same authorization. Automatic scope SHALL remain limited to the named document and current authorized reference inputs. Equivalent routing representation or the native delivery implied by the request SHALL NOT by itself require another confirmation. Ambiguity, negation, questions and explicit conflicting delivery choices SHALL NOT grant edit authority.

#### Scenario: Named facade transfer
- **WHEN** the user asks to apply the right facade details of a uniquely discovered Rhino file to its left side
- **THEN** the service can associate that document for editing and the supplied image as a reference without a redundant permission prompt

#### Scenario: Ambiguous or negative request
- **WHEN** multiple Ready documents have the same name or the request says not to edit that document
- **THEN** the service does not automatically grant edit access

#### Scenario: Explicit Grasshopper delivery
- **WHEN** the user explicitly requests Grasshopper output
- **THEN** choosing Rhino-only output is not treated as equivalent authorization

### Requirement: Native Rhino delivery supports confined downloadable output
An authorized Rhino edit SHALL support saving a downloadable .3dm through an execution-owned output binding. The service SHALL NOT expose arbitrary output paths or overwrite existing files. Operation scope, version and extension SHALL match, and a save SHALL be a separate execution.

#### Scenario: Save a verified Rhino facade
- **WHEN** the agent requests the observed Rhino save-as with a managed .3dm name
- **THEN** the Connector allocates a fresh confined path and uploads the resulting model using the original execution identity

#### Scenario: Unsafe save binding
- **WHEN** the name escapes the execution directory, mismatches the document type, already exists, or is used within a sequence
- **THEN** the request is rejected before host execution

#### Scenario: Existing architectural model exceeds 64 MiB
- **WHEN** a valid managed model is larger than 64 MiB and no larger than the configured 128 MiB default
- **THEN** Cloud, Connector and the supported proxy permit its ticket-authorized transfer while retaining hash, ownership and total-storage checks
