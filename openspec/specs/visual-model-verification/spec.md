# visual-model-verification Specification

## Purpose
Make visual modeling acceptance depend on current, authorized previews and an explicit comparison with task requirements, so users can inspect observed differences, necessary adjustments and the resulting verification before delivery.

## Requirements

### Requirement: Modeling tasks declare persistent visual obligations
Agent-driven reference-image modeling and geometry or appearance work requiring visual acceptance SHALL establish visual obligations before the first relevant host mutation. Agent-driven image-input host modeling and geometry-generation steps SHALL default to requiring review; ambiguous modeling writes SHALL conservatively require it. Pure text, queries, file saving and document administration SHALL NOT require visual review solely for using a host. An obligation SHALL identify its target, reference images where applicable, expected visible outcomes and acceptance criteria. Only an explicit user scope change SHALL remove an established obligation; plan edits alone SHALL NOT remove it.

#### Scenario: Reference-image modeling starts
- **WHEN** a task attempts its first modeling mutation with a reference image
- **THEN** it must establish target-bound visible outcomes and visual acceptance criteria before the mutation proceeds

#### Scenario: User directly reruns saved parameters
- **WHEN** the user directly runs a saved parameter program through the existing deterministic execution path
- **THEN** that action does not start an additional model call solely for visual review
- **AND** any existing affected visual acceptance is invalidated rather than falsely reused

#### Scenario: Model deletes an unfinished review task
- **WHEN** a model deletes or renames a task step with a required visual obligation
- **THEN** the obligation remains required for overall completion unless the user explicitly changes the task scope

### Requirement: Visual review requires actual image access and provenance
A visual review SHALL reference successfully read image content, its authorized capture and target, its relevant modeling executions and any required reference image reads. A file name, image artifact reference or successful capture alone SHALL NOT prove that the image was read. The system SHALL verify provenance and ordering and retain a concise observation, differences, decision and resulting actions. It SHALL NOT claim that structural evidence proves the model's visual judgment is objectively correct.

#### Scenario: Model submits a review without reading the image
- **WHEN** a model claims visual acceptance using an image artifact it has not successfully received as image content
- **THEN** the review is rejected with an instruction to read the image

#### Scenario: Image was read before model transport failure
- **WHEN** an image read succeeded but the model disconnected before recording its review
- **THEN** the read receipt survives recovery and visual acceptance remains pending until the review is submitted

#### Scenario: Wrong target preview
- **WHEN** the submitted preview originates from a different document or unapproved target
- **THEN** it cannot satisfy the obligation even if the image is available and was read

### Requirement: Visual differences drive bounded correction
Review SHALL first assess target visibility, framing and evidence usability, then the task's observable appearance criteria. An empty, materially cropped or unusable preview SHALL NOT pass. A revise decision SHALL identify the specific difference and a corresponding permitted adjustment, followed by a newly captured and read preview. Correction SHALL be bounded by observable progress rather than by a fixed number of cycles: a work item MAY continue to iterate while each cycle produces a materially different observed preview, within the run's execution and no-progress limits. Two consecutive cycles whose preview is byte-identical to an earlier observed preview SHALL stop further adjustment and SHALL be reported as a blocker. Trusted read-only diagnosis SHALL NOT be recorded as a correction. Unknown-effect changes SHALL remain conservatively treated as design-affecting; a caller label SHALL NOT grant a display-only exception. Where a lane offers no trusted view-preparation capability the workflow SHALL report that missing capability rather than presenting arbitrary code as a display-only repair. A preview that is not visible or not framed SHALL be reported as an evidence-acquisition blocker distinct from an unresolved design difference, and SHALL preserve an explicit incomplete outcome. An already satisfactory initial preview SHALL be allowed to pass without artificial changes.

#### Scenario: Empty or cropped viewport
- **WHEN** a review observes no model or material cropping
- **THEN** the obligation remains unsatisfied and a permitted display-recovery action corrects visibility or framing and reads a new preview, or reports a concrete blocker

#### Scenario: Geometry differs from the reference
- **WHEN** the review finds a material mismatch in required proportions, silhouette, openings or site relationships
- **THEN** it records the difference, links the geometry or parameter correction and reviews a subsequent preview before passing

#### Scenario: Initial preview already satisfies the task
- **WHEN** the first valid preview satisfies the declared visual criteria
- **THEN** a review can pass with a concise evidence-based conclusion without an unnecessary modification cycle

#### Scenario: Correction budget is exhausted
- **WHEN** two consecutive correction cycles produce a preview byte-identical to one already observed, so further adjustment is moving nothing
- **THEN** the task reports the remaining differences and available partial results without claiming completion; the stop follows from the absent observable change, not from a fixed number of permitted cycles

#### Scenario: Screenshot failure prompts read-only diagnosis
- **WHEN** image output is unusable and a trusted read-only diagnostic inspects display state
- **THEN** the diagnostic is not recorded as a correction and SHALL NOT be recorded as a geometry change

#### Scenario: A lane offers no trusted display-recovery exit
- **WHEN** visual evidence is unusable on a target whose observed capabilities contain no trusted view-preparation operation
- **THEN** the workflow names the missing capability, keeps arbitrary camera or display code classified as design-affecting, and does not present a different lane's operation as an available recovery

#### Scenario: A new work item does not erase observed history
- **WHEN** a further visual work item is declared on a target whose earlier item is blocked on evidence acquisition
- **THEN** the earlier item keeps its recorded reviews and blocking reason, and the new item does not present the unresolved work as resolved

### Requirement: Visual evidence remains current through delivery
Visual acceptance SHALL cover all required outcomes and be newer than the relevant model or view changes. Later geometry/view changes or observed external target changes SHALL invalidate affected prior acceptance; unknown-effect changes SHALL conservatively invalidate it. A verified file-only save SHALL NOT invalidate appearance review. Final completion SHALL require current visual acceptance and all requested delivery evidence, including combined-result coverage when multiple modeling steps contribute to the deliverable.

#### Scenario: Geometry changes after a passing review
- **WHEN** the same target receives a relevant geometry change after review
- **THEN** the old review cannot complete the task until the changed result is captured, read and reviewed

#### Scenario: Building-only preview omits required site work
- **WHEN** a task includes a building, island and bridges but the accepted preview only covers the building
- **THEN** final completion requires additional current evidence covering the combined required result

#### Scenario: Save follows a valid visual review
- **WHEN** a verified file-only save succeeds after current visual acceptance
- **THEN** the same review can remain valid while saved delivery evidence is checked independently

### Requirement: Users can inspect the visual correction record
The workbench SHALL expose reference and preview evidence, concise observed differences, applied changes, review outcome and remaining blockers within the existing task and process views. It SHALL distinguish image-read success from visual acceptance and restore the same state after refresh or explicit continuation. Legacy tasks without review records SHALL show review evidence as unavailable without fabricating historical reviews. Hidden model reasoning SHALL NOT be exposed or required.

#### Scenario: User checks whether the model adjusted its result
- **WHEN** a visual task has completed a correction cycle
- **THEN** the user can inspect the before/after previews and the difference that motivated the recorded adjustment

#### Scenario: Old task has no visual ledger
- **WHEN** a user opens a historical task without visual records
- **THEN** the workbench preserves its recorded outcome and identifies that structured visual evidence was not collected

### Requirement: Captured observations precede further modeling changes
After a preview of the current modeled result becomes available, the workflow SHALL require an explicit visual observation before allowing another modeling or view change for that target. An empty preview SHALL be recorded as revise or blocked instead of silently triggering unrecorded retries. A blocked review SHALL be allowed to retain the last successfully read image after a later failed change, with an explanation that the current result remains unverified; that historical image SHALL NOT permit a passing review or completion.

#### Scenario: Agent attempts another change without recording the preview
- **WHEN** a current preview is available but has no visual review
- **THEN** the next model or view change is refused with guidance to read and review that preview first

#### Scenario: A failure prevents obtaining a fresh image
- **WHEN** a later execution fails and only an older, already read image remains available
- **THEN** the workflow can record a blocked conclusion using that image and the failure explanation
- **AND** fresh evidence is still required before any passing conclusion

### Requirement: Captured evidence preserves the requested viewport display mode
When capturing a named or active viewport, the system SHALL render using that captured viewport's current display mode rather than implicitly using another globally active viewport's attributes. Capturing SHALL preserve geometry and persistent view state, including restoration of temporary framing. If the requested view or its mode is unavailable, the system SHALL report failure rather than silently supplying a different visual representation.

#### Scenario: Inactive shaded viewport with a wireframe active view
- **WHEN** the requested viewport uses Shaded or Arctic while another active viewport uses Wireframe
- **THEN** its captured image preserves the requested viewport's shaded surfaces and occlusion
- **AND** no geometry, persistent camera or active view is changed to achieve the capture

#### Scenario: Intentionally wireframe viewport
- **WHEN** the requested viewport itself is configured for Wireframe
- **THEN** capture preserves that mode instead of unconditionally forcing shaded output

#### Scenario: Capture failure during temporary framing
- **WHEN** a capture with temporary framing fails
- **THEN** the original projection is restored and failed evidence is not treated as a passed visual review

### Requirement: Visual effects come from trusted execution semantics
The workflow SHALL use observed catalog read_only metadata to recognize trusted queries and SHALL preserve accepted appearance evidence when an execution is classified as nonvisual. A query SHALL NOT create appearance obligations solely because it occurs within a modeling task. Arbitrary code and unknown effects SHALL retain conservative mutation authorization and evidence invalidation; a caller-supplied label SHALL NOT grant a read-only exception. Trusted view preparation SHALL be recognized through the supported operation/version and catalog checks, and a related view change SHALL invalidate affected preview evidence. These policy distinctions do not establish a general-purpose effects taxonomy.

#### Scenario: Query inside a pending modeling task
- **WHEN** a trusted investigation is requested before or after modeling
- **THEN** it remains available without being classified as a modeling write or invalidating an unchanged accepted appearance

#### Scenario: Arbitrary code claims to be read-only
- **WHEN** source code includes a read-only description or caller-supplied effects declaration
- **THEN** the claim alone does not remove mutation authorization, visual obligations or conservative invalidation

### Requirement: Direct image delivery provides verifiable access receipts
An authorized capture image delivered as actual model-visible image content in an execution result SHALL be eligible for the same durable access receipt as an explicit artifact read. The receipt SHALL bind content identity, capture, target, view provenance and delivery. A successful capture, URL or artifact reference without image delivery SHALL NOT establish visual access, and delivery SHALL NOT establish visual acceptance.

#### Scenario: Capture result contains the usable image
- **WHEN** image content from a valid authorized capture is delivered to the model in the tool result
- **THEN** the model can submit a review against that image without a redundant artifact-read call
