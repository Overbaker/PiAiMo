# worker-capability-catalog Specification

## Purpose

Support model-led architectural modeling through composable design methods and aesthetic guidance that help an assistant produce editable results, interpret feedback and refine the work without imposing fixed roles, mandatory workflows or arbitrary limits on judgment.

## Requirements

### Requirement: Design guidance adapts to the current intent
The assistant SHALL be able to enter the modeling process from a new concept, reference, existing model or local edit. Method guidance SHALL be advisory about sequence, decomposition and level of detail. Optional missing details SHALL NOT require blocking a reversible exploratory result when the assistant can state a reasonable assumption.

#### Scenario: Sparse concept prompt
- **WHEN** a concept request leaves a nonessential dimension unspecified
- **THEN** the assistant can state a provisional assumption and produce a meaningful first result without completing a mandatory intake checklist

#### Scenario: Direct local edit
- **WHEN** the user requests a clear local change
- **THEN** the assistant can start there without mandatory research, full replanning, variants or delegation

### Requirement: Delegation supports dynamic purposes
A task SHALL be expressible without selecting a predefined professional role. Optional presets SHALL provide defaults rather than impose knowledge boundaries. The parent SHALL be able to perform work directly or delegate implementation, research, planning suggestions or visual critique based on available capabilities and the current task.

#### Scenario: Novel combined task
- **WHEN** the parent requests a task combining code repair and facade proportion advice
- **THEN** a general worker can receive that purpose without requiring a new role definition or separating it into artificial jobs

#### Scenario: Stronger parent completes directly
- **WHEN** the parent can complete the requested work effectively itself
- **THEN** using no child agent remains a supported successful path

### Requirement: Delegation guidance produces useful parallel execution
The method publication SHALL guide the parent to delegate nontrivial independent work with clear interfaces to the selected fast models by default, batch multiple ready tasks, and avoid duplicating their work. It SHALL explain when direct work or sequential dependencies are preferable, distinguish model reasoning from ordinary vector-processing jobs, and respect the user's worker-model selection.

#### Scenario: Ready implementation and independent research
- **WHEN** both tasks have sufficient inputs and available worker capacity
- **THEN** the guidance leads to a batch of concurrent tasks on permitted fast models rather than serial spawn-and-wait or parent duplication

#### Scenario: Knowledge indexing is requested
- **WHEN** an authorized source is selected for indexing
- **THEN** the assistant submits an ordinary index job and does not create an LLM agent merely to compute embeddings or write vectors

### Requirement: Authorized methods can be read progressively
Skill hints SHALL identify suggested initial resources, not a permanent reading allowlist. Parent and child assistants SHALL be able to discover and read further methods within the same authorized publication during a task without restarting solely to acquire guidance. Actual resource versions SHALL be recorded, and reading a method SHALL NOT change data or execution authority.

#### Scenario: New knowledge needed mid-task
- **WHEN** a worker initially using code guidance needs a composition method
- **THEN** it can read that authorized resource in the same task and the read is recorded

#### Scenario: Unknown optional hint
- **WHEN** an optional hint is unavailable
- **THEN** the caller receives a discoverable diagnostic without automatic task rejection solely for the missing hint

#### Scenario: Foreign project resource
- **WHEN** guidance references a resource outside the task's data authorization
- **THEN** access is denied even though the method catalog is shared

### Requirement: Aesthetic methods are actionable and defeasible
Design methods SHALL connect spatial or visual relationships to possible geometry or parameter changes, observation criteria and conditions where the method is unsuitable. The assistant SHALL honor the user's intended aesthetic over default recipes and SHALL NOT require universal ratios, style labels or a fixed number of alternatives.

#### Scenario: Flat repetitive facade
- **WHEN** visual review identifies an unintended flat or repetitive facade
- **THEN** guidance supports a reasoned change such as depth, hierarchy or rhythm tied to the observed issue rather than arbitrary complexity

#### Scenario: User requests a contrasting aesthetic
- **WHEN** the user explicitly asks for ornament, irregularity or uniformity contrary to a default method
- **THEN** the assistant can adapt or skip that method without being treated as a workflow violation

### Requirement: Iteration preserves useful design decisions
The assistant SHALL preserve user-approved relationships and unaffected model portions during scoped edits unless a necessary dependency is explained. Meaningful user-facing design variables SHALL remain editable through supported model or parameter artifacts. Alternatives SHALL retain provenance rather than silently overwrite the baseline.

#### Scenario: Entrance-only markup
- **WHEN** the user marks the entrance for modification
- **THEN** the revision preserves the approved main massing and unrelated parameters unless an explained dependency requires adjustment

#### Scenario: Parameterized result
- **WHEN** a generated design exposes adjustable height or module spacing
- **THEN** the delivered parameter and model versions correspond to the actual result and support subsequent editing

### Requirement: Visual advice and evidence retain distinct roles
Authorized vision-capable workers SHALL be able to analyze provided images and return advice. Final visual acceptance SHALL still use the reviewing parent's required image evidence under the existing harness. Methods SHALL distinguish geometric, display and preference issues without adding a mandatory number of correction cycles.

#### Scenario: Blank preview
- **WHEN** a preview is blank
- **THEN** the assistant investigates display or capture conditions rather than claiming a satisfactory design or automatically changing its form

#### Scenario: Worker critique
- **WHEN** a worker returns a useful proportion critique
- **THEN** the parent can use it to guide an edit while the critique alone does not constitute the parent's final visual acceptance

### Requirement: Uncertainty follows the evidence
Methods SHALL encourage sourcing when the task needs external evidence without requiring retrieval for every modeling action. Conclusions SHALL state their supported scope and limitations. Uncertainty SHALL follow actual evidence gaps rather than an unconditional unknown output policy, and sample or unverified evidence SHALL NOT be upgraded by assertion.

#### Scenario: Supported scoped finding
- **WHEN** retrieved source content and applicable design facts support a specific comparison
- **THEN** the assistant can give that scoped finding with its evidence instead of being forced into a fixed unknown response

#### Scenario: Styling without regulatory question
- **WHEN** a request only concerns a visual design change that does not need external sources
- **THEN** it can proceed without mandatory regulatory retrieval

### Requirement: Methods remain independent and evaluated by outcomes
The design method publication SHALL be usable by the parent without a delegation runtime and SHALL NOT require a reference checkout or ambient plugins. Evaluation SHALL include design intent, aesthetic coherence, local-edit preservation, editability, unnecessary blocking and end-to-end time. Fixed role counts, tool counts or context-reduction percentages SHALL NOT substitute for outcome evidence.

#### Scenario: No subagent runtime
- **WHEN** the parent has the method publication but delegation is disabled
- **THEN** it can still read the guidance and complete supported modeling tasks

#### Scenario: Model version improves
- **WHEN** a more capable configured model needs fewer delegated tasks or methods
- **THEN** the evaluation accepts the shorter process when the intended outcomes and existing factual checks are satisfied

### Requirement: Runtime skill publication matches available task tools
The delivered Cloud and local skill variants SHALL identify their actual supported invocation paths and record their source versions. A runtime supporting composed task actions SHALL explain that path and its explicit fallback; a local CLI example SHALL NOT be presented as executable in a Cloud-only environment.

#### Scenario: Cloud supports one-call code execution
- **WHEN** the Cloud skill is built and delivered with the composed execution tool enabled
- **THEN** it describes preparation, execution and result delivery through that tool without requiring the legacy reference-forwarding sequence
