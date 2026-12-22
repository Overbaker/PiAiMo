# Multi-target orchestration Specification

## Purpose

Enable a single AiMo conversation and task to coordinate multiple authorized Rhino documents, Grasshopper documents and components while preserving immutable execution targets and trustworthy recovery evidence.

## Requirements

### Requirement: Conversation retains validated target references
The service SHALL retain multiple opaque target references per conversation. References SHALL originate from authenticated current device discovery or trusted execution evidence and SHALL NOT grant device access by themselves.

#### Scenario: Multiple documents in one task
- **WHEN** discovery observes a Rhino document and a Grasshopper document on authorized devices
- **THEN** the model receives distinct reusable references and can select each within the same task

#### Scenario: Unknown or stale reference
- **WHEN** the caller supplies an unknown reference or its device, document or generation is no longer authorized and current
- **THEN** selection or execution is rejected before dispatch

### Requirement: Capability discovery has an explicit target scope
Discovery SHALL expose the full authorized target inventory independently of the current focus. Target-specific capabilities SHALL identify their reference and SHALL NOT be interpreted as capabilities of other targets.

#### Scenario: Rhino focus does not hide Grasshopper
- **WHEN** a task focused on Rhino refreshes discovery and then selects an observed Grasshopper reference
- **THEN** Grasshopper capability lookup uses that Grasshopper target, without restarting the task

### Requirement: Each execution preserves its own target
Each execution SHALL fix its target before dispatch and include it in the request digest. The model tool call identity SHALL include its explicit target reference. Subsequent focus changes SHALL NOT redirect dispatched work, retries or reconciliation.

#### Scenario: Focus changes during capability lookup
- **WHEN** a call for target A is waiting for capability discovery and the current focus changes to B
- **THEN** the call is validated and dispatched only for A, and an identical replay returns its original execution

#### Scenario: Same call identity with different reference
- **WHEN** an accepted tool call is repeated with another target reference
- **THEN** the service rejects the conflicting call without executing it

#### Scenario: Unresolved write on another target
- **WHEN** an earlier execution has unknown effects and another target is selected
- **THEN** a new execution remains blocked until the original execution is reconciled

### Requirement: Target clarification updates future focus
The user SHALL be able to choose a new offered target during an already bound task. Answers SHALL retain revision checks, ownership validation and atomic persistence.

#### Scenario: Bound task accepts another target
- **WHEN** the initiating user answers a current target question with an offered authorized target
- **THEN** future focus changes and earlier execution targets remain unchanged

### Requirement: GH component references come from current host evidence
The Connector SHALL discover executable AiMoGH component selectors using an advertised read-only component inventory operation for the exact selected GH document. It SHALL validate document identity, bounded pagination and component type identity; partial or failed inventory SHALL NOT be treated as an empty complete canvas. ComponentScaffold SHALL remain offline code generation and SHALL NOT create a component reference.

#### Scenario: Select an existing component and return to another document
- **WHEN** a GH document inventory contains two AiMoGH components and the task selects one
- **THEN** its reference preserves the device, host, document and component IDs for code/application, and the task can later select a different document without redirecting prior work

#### Scenario: Component listing is stale or malformed
- **WHEN** inventory reports another document, invalid IDs, inconsistent pagination or a deleted component
- **THEN** unsupported targets are not exposed and a new dispatch to the missing selector is rejected

#### Scenario: Scaffold returns code only
- **WHEN** ComponentScaffold succeeds with code and no target report
- **THEN** no component identity is invented and component creation must use an explicitly selected observed host operation before rediscovery

### Requirement: Explicit compound new-document requests retain creation intent
The service SHALL recognize direct requests to create a new GH document, including compound modeling instructions and instructions to use an independent new or blank GH file. This SHALL authorize only the existing bounded creation path; it SHALL NOT authorize edits to existing documents. Negated, hypothetical, discussion-only and quoted instructions SHALL NOT grant creation authority. Ambiguous wording SHALL continue to require clarification.

#### Scenario: Independent new file with two existing projects
- **WHEN** the user requests an independent new GH file for facade reconstruction while preserving two existing projects, and an unambiguous GH host is observed
- **THEN** the service permits the observed Host creation operation, requires a new execution-owned document receipt for completion, and preserves the existing projects' roles

#### Scenario: No creation consent
- **WHEN** the message asks why creation failed, quotes a creation instruction, or explicitly says not to create a document
- **THEN** it grants no new-document creation authority

### Requirement: Observed host creation is distinguished from missing capabilities
When a requested creation operation is observed at Host scope while the selected target is a document or component, the execution tool SHALL report the required Host scope and current same-device, same-host, same-provider candidates. It SHALL NOT expose that operation for the wrong target or describe it as unobserved. Candidate discovery SHALL NOT itself grant permission or switch targets.

#### Scenario: Creation requested from an existing GH document
- **WHEN** GH creation is observed at Host scope and the model requests it while focused on one of two existing GH documents
- **THEN** discovery instructs selection of the observed GH Host reference, without changing either existing document

#### Scenario: Host unavailable or operation unobserved
- **WHEN** no ready matching Host is observed or the operation has not been observed
- **THEN** discovery requests refresh or clarification without inventing targets, versions, or permission

### Requirement: GH runtime registrations survive duplicate persisted identities
Opening a saved GH definition SHALL NOT add another open definition with the same document ID. Registering or removing a detached duplicate component SHALL NOT replace or unregister a surviving component belonging to another runtime document object.

#### Scenario: Reopen a saved active definition
- **WHEN** a saved definition has an ID already open
- **THEN** the duplicate is rejected before addition and the original component remains registered

### Requirement: Explicit continuation retains generated task artifacts
A continuation SHALL permit reuse of available generated artifacts recorded in an earlier run of the same project, conversation and task chain. Unrelated, future or unrecorded artifacts SHALL NOT be granted access through this rule.

#### Scenario: Continue a draft delivery
- **WHEN** the user continues a task with a saved GH draft in an earlier run
- **THEN** the draft remains accessible without being mistaken for a final verified result

### Requirement: Capability effects preserve observed mutability
Discovery SHALL preserve host-declared operation mutability for downstream scope validation. Missing or unrecognized declarations SHALL remain unknown; operation names SHALL NOT be used to infer read-only behavior. Older catalogs without this optional metadata SHALL remain readable without being granted read-only trust.

#### Scenario: Older operation catalog
- **WHEN** an operation advertises no mutability or an unsupported value
- **THEN** its capability remains identifiable but its mutability is unknown, even if its name begins with get or read

#### Scenario: Explicit host declaration
- **WHEN** a host advertises an operation as read-only or mutating
- **THEN** Connector discovery preserves that declaration in the Cloud capability catalog

### Requirement: Capability inspection is separate from target selection
The service SHALL provide explicit inspection that cannot mutate conversation focus or working-set permissions. Target selection SHALL be a separate validated action under the working-set policy. Each execution SHALL continue to fix its own explicit target independently of later focus changes.

#### Scenario: Inspect B while working on A
- **WHEN** the model inspects capabilities for observed target B while the confirmed focus is A
- **THEN** A remains the focus and no permission to modify B is added

### Requirement: Scope failures expose a recoverable target requirement
Target-specific capability selection SHALL distinguish missing document selection, missing component selection, stale target, incomplete observation and genuinely unavailable capability. Where observed candidates exist, the service SHALL return appropriate candidates and a next action without inventing identities or automatically dispatching writes. Component preparation SHALL be based on actual supported operations and resulting host evidence.

#### Scenario: GH code requested at host scope
- **WHEN** GH code exists but focus is only the GH host
- **THEN** selection reports the required document/component scope and available candidates instead of asserting that the code language is unavailable

#### Scenario: Empty GH document needs a controller
- **WHEN** the confirmed GH document contains no executable controller
- **THEN** the service exposes an observed supported preparation path or a concrete blocker, and registers a component target only after creation is evidenced and rediscovered

#### Scenario: Mutating operation rejects a stale generation before modification
- **WHEN** a single typed operation returns a complete original TargetGenerationMismatch failure with no effects and no successful compilation
- **THEN** the model may submit a new request with the observed generation while retaining the original failed execution, without treating that pre-mutation refusal as an unknown write
- **AND** aggregate Sequence/Compose failures, incomplete reports, code failures and reported effects do not receive this repair exception

### Requirement: Explicit continuation retains user-provided inputs
A continuation SHALL permit read access to artifacts that were frozen inputs of an earlier run of the same project, conversation and task chain, including user-uploaded reference images, without a new working-set decision. This access SHALL be read-only and SHALL NOT add, widen or imply any modification authority, delivery change or target selection. Artifacts from other conversations, later runs or unrecorded uploads SHALL NOT be granted by this rule.

#### Scenario: Continue modeling from an analysed reference image
- **WHEN** the user analysed a reference image in an earlier run, then sends "继续" without re-selecting it
- **THEN** the model can read that image in the continuation without a working-set proposal

#### Scenario: Reference read does not grant writes
- **WHEN** the continuation reads the earlier reference image
- **THEN** the effective working set and its modification permissions are unchanged

#### Scenario: Unrelated upload stays forbidden
- **WHEN** the continuation requests an artifact uploaded in another conversation of the same project
- **THEN** the read is rejected as before

### Requirement: Target-scoped discovery carries the current generation
Discovery and inspection results SHALL carry the target generation reported by the device for every target that participates in optimistic concurrency, so that a first mutating call can be constructed without a prior rejection. The service SHALL NOT strip a reported generation when projecting results to the model. A target whose device does not report a generation SHALL be presented without one, distinguishably from generation 1, and SHALL keep using the existing reject-then-retry path. A reported generation SHALL NOT be treated as a lock; a later mismatch still follows the existing rejection and repair rules.

#### Scenario: First mutation after discovery
- **WHEN** the model discovers a Grasshopper host target whose device reports a generation and issues a mutating operation with that generation
- **THEN** the operation is accepted without a `TargetGenerationMismatch` round trip when nothing changed in between

#### Scenario: Device does not report a generation
- **WHEN** the device omits the generation for a target
- **THEN** the projected target carries no generation and the model cannot mistake it for generation 1

#### Scenario: Generation changed after discovery
- **WHEN** another execution advanced the target between discovery and the call
- **THEN** the existing mismatch rejection reports the current generation as today

### Requirement: Capability inspection returns each catalog once
A discovery or inspection result SHALL present each device observation, target inventory and operation catalog exactly once. A target-focused section SHALL reference the observation it belongs to instead of repeating its contents.

#### Scenario: Inspect a single-device target
- **WHEN** the model inspects one target on the only connected device
- **THEN** the result contains one copy of that device's operation catalog and target list

#### Scenario: Full inventory remains available
- **WHEN** discovery is requested without a target
- **THEN** the full authorized target inventory is still returned as required by explicit target scope

### Requirement: Task capability bundles preserve precise target authority
In automatic tool preference mode, the system SHALL support a bounded set of observed code and operation capabilities for one authorized target without requiring a lane change for each code, inspection, capture or save transition. Explicit language preferences, exact parameter validation, target identity and current execution authorization SHALL remain enforced.

#### Scenario: Code followed by capture on one target
- **WHEN** code execution and capture are observed members of the current target task bundle
- **THEN** the parent can invoke them in sequence without reselecting capability lanes and both executions bind the same validated target

#### Scenario: Explicit language restriction
- **WHEN** the user explicitly restricts the run to one code language
- **THEN** a task bundle does not introduce another executable code lane

#### Scenario: Capability budget exceeded
- **WHEN** the available target catalog exceeds the task tool budget
- **THEN** the exposed bundle is bounded to task-relevant observed capabilities and retains a way to request missing capabilities

### Requirement: Discovery reuse distinguishes catalogs from live target authority
The system SHALL reuse unchanged capability catalogs within a bounded validity policy and coalesce equivalent concurrent requests. It SHALL distinguish catalog validity from target presence, document generation and authorization. Reconnects, relevant capability changes and target or authority invalidation SHALL prevent stale execution. Target-specific discovery SHALL avoid enumerating unrelated devices when the validated target already identifies its device.

#### Scenario: Stable target and catalog
- **WHEN** consecutive tool surface requests concern the same valid catalog and target epoch
- **THEN** the system reuses that catalog instead of retrieving its full contents for each surface request and reports the reuse basis

#### Scenario: Reconnection or changed generation
- **WHEN** a device reconnects or the target document generation changes
- **THEN** stale target observations cannot authorize execution and affected cached observations are refreshed or rejected

#### Scenario: Revoked working set authority
- **WHEN** scope authorization is revoked while a catalog remains cached
- **THEN** the cached catalog does not authorize an execution in the revoked scope

### Requirement: Known routing facts do not require model guessing
The system SHALL bind omitted routing generations from a current validated target observation when available, reject conflicting explicit values and refresh unknown observations. Unknown capability names SHALL return exact observed candidates without silently executing a different operation.

#### Scenario: Missing generation with current evidence
- **WHEN** an authorized operation omits a generation already established by a current target observation
- **THEN** the service binds that observed generation without an extra user confirmation

#### Scenario: Explicit generation conflict
- **WHEN** a request specifies a generation different from the current target
- **THEN** the operation is rejected before host execution with current target evidence

#### Scenario: Guessed operation name
- **WHEN** a requested operation name is absent from the observed catalog
- **THEN** the response identifies supported candidates and does not silently substitute one

### Requirement: Task evidence projections are compact and coverage-aware
The system SHALL provide bounded task-relevant scene evidence with source references, units, target identity and declared coverage or missing information. Native artifacts too large or unsuitable for model context SHALL default to metadata and authorized retrieval references.

#### Scenario: Facade and storefront investigation
- **WHEN** a facade task needs upper panels and ground-level storefronts
- **THEN** its evidence projection identifies coverage for both areas or explicitly reports the missing area for targeted investigation

#### Scenario: Large native model
- **WHEN** a completed native model exceeds model context limits
- **THEN** the parent receives its type, size, available verification metadata and authorized retrieval reference without needing a failed binary context read

### Requirement: Explicit lightweight delivery scope governs completion
When the user requests screenshots, Grasshopper definitions or other lightweight deliverables instead of a whole native model, the system SHALL honor that scope without requiring a full .3dm save, upload, download or native-file validation for completion. Claimed deliverables SHALL exist as authorized available artifacts and retain their execution or visual verification provenance. Existing native-file capabilities SHALL NOT expand this task's delivery scope automatically.

#### Scenario: Screenshots and reusable programs are the available result
- **WHEN** the task has passed visual previews and successfully executed reusable parameter programs and the user requests lightweight delivery
- **THEN** those actual artifacts can be delivered with their source references without uploading the whole .3dm model

#### Scenario: No Grasshopper definition was generated
- **WHEN** the available lightweight implementation is a Rhino C# parameter program and no GH definition exists
- **THEN** the system identifies that representation accurately and does not fabricate a .gh file or claim an uncreated artifact

#### Scenario: GH is an alternative or conditional example
- **WHEN** the user asks for lightweight files such as screenshots/GH or permits a GH definition only if one was actually generated
- **THEN** that mention alone does not create a mandatory GH file obligation, and verified requested screenshots and programs can satisfy completion

#### Scenario: GH is explicitly required
- **WHEN** the user explicitly requests delivery of a GH file or definition, including alongside screenshots or after declining a Rhino upload
- **THEN** a missing GH file still blocks completion and an ordinary continuation preserves that explicit requirement

#### Scenario: Historical native transfer was abandoned
- **WHEN** the user removes whole-model delivery after an incomplete native transfer
- **THEN** available lightweight artifacts remain accessible while the old execution's missing-output evidence and the abandoned run status remain historical facts rather than being rewritten as success

### Requirement: Explicit transfer closure survives Connector recovery
For a known terminal execution with incomplete transfer that the user explicitly closes, Cloud and Connector SHALL preserve a durable execution-scoped closure, retain original host results and local evidence, and prevent subsequent autonomous upload, reconciliation or host replay for that execution. Closure synchronization SHALL precede startup recovery. Compatibility negotiation, authoritative identity checks and original byte-size metadata SHALL be preserved.

#### Scenario: Closed transfer reconnects
- **WHEN** a capable Connector reconnects with an execution whose transfer Cloud has closed
- **THEN** its negotiated welcome closure receipt is persisted before recovery begins and that execution causes no new output-upload or host-execution work

#### Scenario: A publisher was already awaiting upload
- **WHEN** an explicit close arrives while output publication is in flight
- **THEN** the system attempts to abort the current request, prevents further upload or completion requests, and prevents a late publisher from overwriting the closure or marking missing output complete

#### Scenario: A genuine local completion races an older Cloud closure
- **WHEN** local publication actually completed at a revision newer than the Cloud closure receipt
- **THEN** Connector retains that genuine local result without demoting it, durably suppresses further recovery, and does not rewrite Cloud's already-closed incomplete history

#### Scenario: Legacy acknowledgement and invalid identity
- **WHEN** an acknowledgement contains no closure metadata or a proposed closure has an unknown execution or unresolved host outcome
- **THEN** an ordinary acknowledgement preserves existing recovery behavior and the invalid closure cannot erase uncertainty or authorize a new execution

#### Scenario: Closed execution still has an upload ticket
- **WHEN** an old ticket attempts to create, transfer or complete output for a closed execution
- **THEN** Cloud refuses that upload while preserving existing available artifacts and uploads belonging to other executions

### Requirement: Redundant delivery proposals do not create an input gate
The system SHALL distinguish the user's artifact delivery requirements from the working-set delivery mode that authorizes substitution of a GH result. A model proposal that retains the same authorized resources, roles, output bindings and routing mode and merely tries to specialize automatic delivery to Rhino geometry for a non-GH task SHALL preserve the current automatic working set and return actionable continuation guidance without asking the user to confirm it.

#### Scenario: Lightweight facade task retains its selected document
- **WHEN** a task requests PNG previews and reusable Rhino programs, has no GH-result obligation, and proposes the same working scope with automatic delivery changed to Rhino geometry
- **THEN** the proposal creates no input request or working-set revision and the task continues under the user's existing lightweight delivery requirements

#### Scenario: A real permission or GH substitution changes
- **WHEN** a proposal changes a target, role, output binding or routing mode, or would replace a current or continued GH-result obligation with Rhino geometry
- **THEN** the redundant-proposal shortcut does not apply and existing authorization and confirmation checks remain effective

### Requirement: Selecting a code lane does not hide observed document operations
Capability discovery SHALL apply a code lane's required target scope only to that code lane. When a GhCode focus is active and the target is a Grasshopper document, discovery SHALL still return the requested document-scope native operations that the catalog observes for that target, and SHALL separately state the component scope that the code lane requires together with candidate component targets. The list of unobserved names SHALL contain only names absent from the catalog or not applicable to the target; names that exist at a different scope SHALL be reported as scope mismatches, not as unobserved.

#### Scenario: Native GH reads after selecting GhCode
- **WHEN** the model has selected the GhCode lane and discovers `gh_get_component_info` and `gh_capture_preview` on a Grasshopper document target
- **THEN** both operations are returned as executable, the unobserved list is empty, and the result states that GhCode requires a component target

#### Scenario: Operation absent from the catalog
- **WHEN** a requested operation name does not exist in the observed catalog
- **THEN** only that name is listed as unobserved
