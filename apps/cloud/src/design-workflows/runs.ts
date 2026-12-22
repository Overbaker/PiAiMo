// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationModelPort } from '../conversation-model-port.js';
import { readFileSync } from 'node:fs';
import { assertContract, canonicalJson, programReferences, validateProgram } from '@aimo/contracts';
import type { ArtifactRef, DesignModuleEnvironment, DesignWorkflowPartialRerunSubmit, DesignWorkflowRun, DesignWorkflowRunSubmit, DesignWorkflowSnapshot, JsonObject, JsonValue, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { AiMoSessionService } from '../sessions.js';
import type { CloudServices } from '../services/index.js';
import type { WorkflowRuntimePort } from '@aimo/durable-host';
import type { FrozenWorkflow } from '@aimo/host-api';
import { freezeWorkflow } from './run-session.js';
import { DesignResourceGraph } from './resource-graph.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { loadAuthorizedProgram } from '../parameter-programs.js';
import { fail, now, id } from '../store.js';
import { targetIdentity } from '../working-set.js';
import { WorkflowBindings, type FrozenBindings } from './bindings.js';
import { DesignModules } from './modules.js';
import { moduleExecutionContext } from './executors.js';
import type { CompiledWorkflow } from './compile.js';
import { recordKey, stableIdentity } from './inputs.js';
import { instanceSignature, projectWorkflowRun, type WorkflowRunProjection } from './run-projection.js';
import { ContentBaselines } from './content-baselines.js';
import { cacheInvalidation, cacheKey, type CacheInvalidation, type CacheParts, type NodeOutputRecord } from './node-cache.js';
import { instanceExecutions, nodeStepId, nodeCompleted, receiptVerified, unresolvedExecution } from './node-evidence.js';
import { nodeContract, type NodeContract } from './node-contract.js';
import { assertScalarParameter, checkedRunInput, portValueHash, portValueValid, readOutputValues, type InstancePortPlan, type PortValueRecord, type PortValueSource, type WorkflowRunInput } from './typed-data.js';

export { instanceToolId } from './node-evidence.js';
export type { WorkflowRunInput } from './typed-data.js';
export type WorkflowRunSubmit = DesignWorkflowRunSubmit;
/** Runtime public inputs are a domain option until the canonical submit DTO carries them. */
export interface WorkflowRunOptions { inputs?: WorkflowRunInput[] | undefined }
export interface WorkflowRunInstance {
  instancePath: string[]; title: string; moduleRef?: { moduleId: string; version: number }; parameters: JsonObject;
  target: TargetAddress; dependencies: number[];
  /** Absent on records accepted before typed data and outer contracts existed. */
  planning?: 'deterministic' | 'adaptive'; effects?: 'read_only' | 'writes_host'; ports?: InstancePortPlan; contract?: NodeContract;
  environment?: DesignModuleEnvironment; baselineSequence?: number;
}
export interface ReusedWorkflowInstance { instancePath: string[]; sourceExecutionIds: string[]; artifactRefs: ArtifactRef[] }
export interface WorkflowExecutionRecord {
  supervisorId?: number; view: DesignWorkflowRun; binding: FrozenBindings; instances: WorkflowRunInstance[];
  lineageInstances?: WorkflowRunInstance[];
  rerun?: { sourceWorkflowRunId: string; invalidatedInstancePaths: string[][]; reusedInstances: ReusedWorkflowInstance[]; invalidations?: Array<{ instancePath: string[]; reason: CacheInvalidation }> };
  runtimeInputs?: PortValueRecord[];
  /** Explicit rebinding after a reconnect; the accepted view keeps the original binding snapshot. */
  activeBinding?: FrozenBindings; rebindings?: Array<{ bindingId: string; clientRequestId: string; at: string }>;
}
export type WorkflowPartialRerunSubmit = DesignWorkflowPartialRerunSubmit;
interface PreparedWorkflowRun { binding: FrozenBindings; snapshot: DesignWorkflowSnapshot; instances: WorkflowRunInstance[]; refs: ArtifactRef[]; inputs: PortValueRecord[] }
interface PendingSupervisorStart { frozen: FrozenWorkflow; requestId: string }
const pathKey = (path: string[]): string => canonicalJson(path);
const portKey = (path: string[], portId: string): string => canonicalJson([path, portId]);
/** The canonical runtime inputs of a run: the frozen root public input values, without their hashes. */
const runInputs = (values: PortValueRecord[] | undefined): Pick<DesignWorkflowRun, 'inputs'> => values?.length ? { inputs: values.map(value => ({ portId: value.portId, schema: structuredClone(value.schema), value: structuredClone(value.value) })) } : {};
const generation = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata.targetGeneration : target.kind === 'host_selector' ? target.targetGeneration : undefined;

/** Admission freezes domain state; Durable tasks own scheduling and host effects. */
export class WorkflowRuns {
  readonly modules: DesignModules;
  readonly bindings: WorkflowBindings;
  readonly baselines: ContentBaselines;
  constructor(readonly service: CloudServices | AiMoSessionService, private readonly model?: ConversationModelPort, private readonly tasks?: WorkflowRuntimePort) {
    this.modules = new DesignModules(service.store, (actor, projectId) => { service.project(actor, projectId); }, service.artifacts);
    this.bindings = new WorkflowBindings(service as AiMoSessionService);
    this.baselines = new ContentBaselines(service.store, service.artifacts);
  }
  /** The Cloud admission and Durable task transactions have separate crash boundaries. */
  async reconcilePendingStarts(): Promise<void> {
    for (const pending of this.service.store.all<PendingSupervisorStart>('design_workflow_pending_start')) {
      await this.startSupervisor(pending.frozen, pending.requestId);
    }
  }
  private async startSupervisor(frozen: FrozenWorkflow, requestId: string): Promise<void> {
    if (!this.tasks) fail(503, 'workflow_runtime_unavailable', 'capability', 'Workflow execution requires Durable tasks.');
    const pending = this.service.store.get<PendingSupervisorStart>('design_workflow_pending_start', frozen.runId);
    // start atomically deduplicates both request identity and run identity in Durable.
    await this.tasks.start(pending?.frozen ?? frozen, pending?.requestId ?? requestId);
    this.service.store.delete('design_workflow_pending_start', frozen.runId);
  }
  private async requireSelected(conversationId: string, workers = false): Promise<void> {
    if (!this.tasks) fail(503, 'workflow_runtime_unavailable', 'capability', 'Workflow execution requires the Durable task extension.');
    try { await this.tasks.assertSelected(conversationId, workers); }
    catch (error) { fail(409, error instanceof Error ? error.message : 'workflow_extension_not_selected', 'capability', 'Select the design-workflows extension and, for adaptive nodes, workers before accepting this workflow.'); }
  }
  read(actor: Actor, runId: string): DesignWorkflowRun {
    this.service.getRun(actor, runId);
    const record = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
    const plan = this.service.progress.record(runId);
    const executions = this.service.store.all<ExecutionRecord>('execution');
    const nodeExecutions = record.instances.flatMap((instance, index) => {
      const stepId = nodeStepId(this.service.store, runId, index, plan);
      return stepId ? [{ instancePath: instance.instancePath, planStepId: stepId, executionIds: instanceExecutions(this.service.store, runId, index, executions).map(value => value.submit.executionId) }] : [];
    });
    return assertContract<DesignWorkflowRun>('DesignWorkflowRun', { ...record.view, ...runInputs(record.runtimeInputs), nodeExecutions });
  }

  readProjection(actor: Actor, runId: string): WorkflowRunProjection {
    return projectWorkflowRun(this, actor, runId);
  }

  async previewRerun(actor: Actor, input: WorkflowPartialRerunSubmit, options: WorkflowRunOptions = {}): Promise<WorkflowRunProjection> {
    assertContract('DesignWorkflowPartialRerunSubmit', input);
    this.service.getRun(actor, input.sourceWorkflowRunId);
    const source = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', input.sourceWorkflowRunId);
    const prepared = await this.prepare(actor, input, this.rerunInputs(source, input.snapshotId, options.inputs));
    if (source.view.projectId !== prepared.binding.projectId || source.view.snapshot.workflowId !== prepared.snapshot.workflowId) fail(409, 'workflow_rerun_source_invalid', 'conflict', 'Partial rerun must preserve the workflow and project identity.');
    return projectWorkflowRun(this, actor, input.sourceWorkflowRunId, { snapshotId: prepared.snapshot.snapshotId, instances: prepared.instances, selected: input.fromInstancePaths ?? [] });
  }

  /**
   * Inputs of a rerun or its preview. Omitted inputs default to the source run's frozen values for every root
   * public input the new snapshot still declares with the exact same schema; an explicit list (even empty) wins.
   */
  private rerunInputs(source: WorkflowExecutionRecord, snapshotId: string, explicit: WorkflowRunInput[] | undefined): WorkflowRunInput[] {
    if (explicit) return explicit;
    const compiled = this.service.store.get<{ compiled: CompiledWorkflow }>('design_workflow_compiled', snapshotId)?.compiled;
    if (!compiled) return [];
    return (source.runtimeInputs ?? []).filter(value => compiled.publicPorts.some(port => port.direction === 'input' && port.portId === value.portId && canonicalJson(port.endpoint.port.schema) === canonicalJson(value.schema)))
      .map(value => ({ portId: value.portId, schema: structuredClone(value.schema), value: structuredClone(value.value) }));
  }

  private cacheReason(actor: Actor, sourceRunId: string, instance: WorkflowRunInstance, recorded: NodeOutputRecord | undefined): CacheInvalidation | undefined {
    const resolved = this.resolveInputs(actor, sourceRunId, instance);
    const current: CacheParts = { planning: instance.planning!, moduleRef: instance.moduleRef ?? null, moduleContentHash: instance.moduleRef ? this.modules.read(actor, instance.moduleRef).contentHash : null,
      parameters: { ...instance.parameters, ...resolved.values }, inputs: resolved.inputs, environment: instance.environment ?? null, target: targetIdentity(instance.target), contentBaseline: this.baselines.current(this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', sourceRunId).view.projectId, instance.target)?.contentHash ?? null };
    const reason = cacheInvalidation(recorded, current);
    if (reason) return reason;
    if (!recorded || !current.environment || !current.moduleRef || !current.moduleContentHash || current.contentBaseline === null) return 'outputs_unverified';
    return cacheKey(current) === recorded.cacheKey ? undefined : 'input_changed';
  }

  /** The binding that pending work must still satisfy: an explicit rebinding, else the accepted one. */
  activeBinding(runId: string): FrozenBindings {
    const record = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
    return record.activeBinding ?? record.binding;
  }

  private async prepare(actor: Actor, input: WorkflowRunSubmit, runtimeInputs: WorkflowRunInput[] = []): Promise<PreparedWorkflowRun> {
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must submit a workflow.');
    const binding = this.service.store.require<FrozenBindings>('design_binding_snapshot', input.bindingId);
    this.model?.authorize(actor, binding.conversationId);
    await this.requireSelected(binding.conversationId);
    this.service.project(actor, binding.projectId);
    if (binding.principalId !== actor.principalId || binding.snapshotId !== input.snapshotId) fail(403, 'workflow_binding_forbidden', 'auth', 'Bindings do not belong to this user and workflow snapshot.');
    this.bindings.assertCurrent(actor, binding);
    const board = this.service.board(actor, input.boardId);
    if (board.projectId !== binding.projectId) fail(403, 'workflow_board_forbidden', 'auth', 'Board and workflow belong to different projects.');
    if (board.revision !== input.expectedBoardRevision) fail(409, 'board_revision_conflict', 'conflict', 'Board changed before workflow admission.');
    const snapshot = this.service.store.all<DesignWorkflowSnapshot>('design_workflow_snapshot').find(value => value.snapshotId === input.snapshotId);
    if (!snapshot || snapshot.projectId !== binding.projectId) fail(403, 'workflow_snapshot_forbidden', 'auth', 'Workflow snapshot does not match the project.');
    const compiled = this.service.store.require<{ compiled: CompiledWorkflow }>('design_workflow_compiled', input.snapshotId).compiled;
    const leaves = compiled.instances.filter(value => value.node.kind !== 'subworkflow');
    if (!leaves.length || leaves.length > 64) fail(409, 'workflow_plan_limit', 'capability', 'The current task plan supports 1–64 executable steps.');
    // Root public inputs are supplied per run with their exact declared schema; nothing is coerced.
    const publicInputs = compiled.publicPorts.filter(port => port.direction === 'input');
    if (!Array.isArray(runtimeInputs) || runtimeInputs.length > 128) fail(400, 'workflow_input_invalid', 'validation', 'Runtime inputs are invalid.');
    const supplied = new Map<string, PortValueRecord>();
    for (const value of runtimeInputs) {
      const port = publicInputs.find(candidate => candidate.portId === value?.portId);
      if (!port || supplied.has(port.portId)) fail(400, 'workflow_input_unknown', 'validation', 'Runtime inputs must name each public input port once.');
      supplied.set(port.portId, checkedRunInput({ portId: port.portId, schema: port.endpoint.port.schema }, value));
    }
    const sources = new Map<string, { source: PortValueSource; value?: JsonValue }>();
    for (const literal of compiled.literals) {
      if (!portValueValid(literal.target.port.schema, literal.value)) fail(409, 'workflow_input_value_invalid', 'validation', `Literal ${literal.target.instancePath.join('/')}:${literal.target.port.portId} does not satisfy its typed port.`);
      sources.set(portKey(literal.target.instancePath, literal.target.port.portId), { source: { kind: 'literal', valueHash: portValueHash(literal.target.port.schema, literal.value) }, value: literal.value });
    }
    for (const port of publicInputs) {
      const value = supplied.get(port.portId);
      if (value) sources.set(portKey(port.endpoint.instancePath, port.endpoint.port.portId), { source: { kind: 'public_input', valueHash: value.valueHash }, value: value.value });
    }
    for (const edge of compiled.bindings) sources.set(portKey(edge.target.instancePath, edge.target.port.portId), { source: { kind: 'binding', sourcePath: structuredClone(edge.source.instancePath), sourcePortId: edge.source.port.portId } });
    const consumed = new Set([...compiled.bindings.map(edge => portKey(edge.source.instancePath, edge.source.port.portId)), ...compiled.publicPorts.filter(port => port.direction === 'output').map(port => portKey(port.endpoint.instancePath, port.endpoint.port.portId))]);
    const baselineSequence = this.baselines.sequence(binding.projectId);
    const indices = new Map(leaves.map((value, index) => [value.instancePath.join('/'), index]));
    const instances: WorkflowRunInstance[] = [], refs = new Map<string, ArtifactRef>();
    for (const leaf of leaves) {
      const where = leaf.instancePath.join('/');
      const ports: InstancePortPlan = { inputs: [], outputs: [] }, portValues: JsonObject = {};
      for (const port of leaf.node.ports) {
        if (port.direction === 'output') { ports.outputs.push({ portId: port.portId, schema: structuredClone(port.schema), consumed: consumed.has(portKey(leaf.instancePath, port.portId)) }); continue; }
        const value = sources.get(portKey(leaf.instancePath, port.portId));
        if (!value) { if (port.required) fail(409, 'workflow_input_required', 'validation', `Input ${where}:${port.portId} requires a value.`, { instancePath: [...leaf.instancePath], portId: port.portId }); continue; }
        ports.inputs.push({ portId: port.portId, schema: structuredClone(port.schema), source: structuredClone(value.source) });
        if (value.value !== undefined) portValues[port.portId] = structuredClone(value.value);
      }
      const rolePath = leaf.instancePath.slice(0, -1);
      // Structured location of a refusal: the exact instance and, for bindings, the role in its scope.
      const at = { instancePath: [...leaf.instancePath] }, roleAt = { ...at, scopePath: [...rolePath], ...(leaf.node.documentRoleId ? { roleId: leaf.node.documentRoleId } : {}) };
      const bound = binding.bindings.find(value => value.roleId === leaf.node.documentRoleId && canonicalJson(value.instancePath) === canonicalJson(rolePath));
      const role = compiled.documentRoles.find(value => value.role.roleId === leaf.node.documentRoleId && canonicalJson(value.instancePath) === canonicalJson(rolePath))?.role;
      const dependencies = [...new Set(compiled.dependencies.filter(edge => canonicalJson(edge.targetPath) === canonicalJson(leaf.instancePath)).map(edge => indices.get(edge.sourcePath.join('/'))!))];
      if (leaf.node.kind === 'action') {
        // Adaptive design node: the planner works inside the node; the outer contract comes from its role.
        if (!bound || !role) fail(409, 'workflow_role_required', 'conflict', 'Every native action needs an exact frozen document-role binding.', roleAt);
        instances.push({ instancePath: leaf.instancePath, title: leaf.node.title, parameters: { ...(leaf.node.parameters ?? {}), ...portValues }, target: bound.target, dependencies, planning: 'adaptive', effects: role.use === 'read' ? 'read_only' : 'writes_host', ports, baselineSequence });
        continue;
      }
      if (leaf.node.kind !== 'module' || !leaf.node.moduleRef) fail(409, 'workflow_node_executor_unavailable', 'capability', 'This node kind has no workflow execution adapter yet.', at);
      const module = this.modules.verifySources(actor, leaf.node.moduleRef);
      if (module.manifest.kind === 'code_package') {
        // 3.4: a multi-file C# package runs through the registered package executor (entry + separate compilation
        // units, never concatenated) only when its exact compiled build and the host's package lane are present.
        if (leaf.node.ports.length) fail(409, 'workflow_port_adapter_unavailable', 'capability', `Instance ${where} is a code package; typed ports need an explicit adapter module.`, at);
        if (leaf.node.parameters && Object.keys(leaf.node.parameters).length) fail(409, 'module_parameters_unsupported', 'validation', `Instance ${where} is a code package and accepts no program parameters.`, at);
        if (!bound || !role) fail(409, 'workflow_role_required', 'conflict', 'Every native module needs an exact frozen document-role binding.', roleAt);
        // Code can do anything the host API allows: it is a writer and needs an editing role.
        if (role.use === 'read') fail(409, 'workflow_effects_forbidden', 'auth', 'The module effects exceed its frozen document role.', at);
        const observation = await this.service.devices.discover(bound.target.deviceId, bound.target);
        const context = moduleExecutionContext(module, observation, bound.target);
        const assessment = this.modules.executors.assess(module, undefined, context);
        if (assessment.reasons.length) fail(409, 'workflow_executor_unavailable', 'capability', assessment.reasons.join(', '), at);
        for (const file of module.manifest.files) { this.modules.verifyArtifact(actor, binding.projectId, file.artifactRef); refs.set(canonicalJson(file.artifactRef), file.artifactRef); }
        instances.push({ instancePath: leaf.instancePath, title: leaf.node.title, moduleRef: leaf.node.moduleRef, parameters: {}, target: bound.target, dependencies, planning: 'deterministic', effects: 'writes_host', ports, ...(context ? { environment: structuredClone(context.environment) } : {}), baselineSequence });
        continue;
      }
      if (module.manifest.kind !== 'parameter_program' || !module.manifest.programRef) fail(409, 'workflow_module_executor_unavailable', 'capability', 'This graph requires a module or port adapter that is not registered.', at);
      // The node's public interface must be the module's own declared interface.
      for (const port of leaf.node.ports) {
        const declared = module.manifest.ports.find(value => value.portId === port.portId);
        if (!declared || declared.direction !== port.direction || canonicalJson(declared.schema) !== canonicalJson(port.schema)) fail(409, 'workflow_port_contract_mismatch', 'validation', `Instance ${where} port ${port.portId} differs from its module interface.`, { ...at, portId: port.portId });
      }
      for (const declared of module.manifest.ports) if (declared.direction === 'input' && declared.required && !leaf.node.ports.some(port => port.portId === declared.portId)) fail(409, 'workflow_port_contract_mismatch', 'validation', `Instance ${where} omits required module input ${declared.portId}.`, { ...at, portId: declared.portId });
      if (!bound || !role) fail(409, 'workflow_role_required', 'conflict', 'Every native module needs an exact frozen document-role binding.', roleAt);
      if (role.use === 'read' && module.manifest.effects !== 'read_only') fail(409, 'workflow_effects_forbidden', 'auth', 'The module effects exceed its frozen document role.', roleAt);
      const source = loadAuthorizedProgram(this.service.artifacts, actor, binding.projectId, module.manifest.programRef);
      for (const port of leaf.node.ports) if (port.direction === 'input') assertScalarParameter(where, port, source.parameters.find(definition => definition.name === port.portId));
      // Bound inputs keep their program default at admission and are replaced by exact upstream values at dispatch.
      const program = validateProgram({ ...source, values: { ...source.values, ...(leaf.node.parameters ?? {}), ...portValues } });
      const observation = await this.service.devices.discover(bound.target.deviceId, bound.target);
      const context = moduleExecutionContext(module, observation, bound.target);
      const assessment = this.modules.executors.assess(module, program, context);
      if (assessment.reasons.length) fail(409, 'workflow_executor_unavailable', 'capability', assessment.reasons.join(', '), at);
      for (const ref of [...module.manifest.files.map(file => file.artifactRef), module.manifest.programRef, ...programReferences(program)]) { this.modules.verifyArtifact(actor, binding.projectId, ref); refs.set(canonicalJson(ref), ref); }
      instances.push({ instancePath: leaf.instancePath, title: leaf.node.title, moduleRef: leaf.node.moduleRef, parameters: program.values, target: bound.target, dependencies, planning: 'deterministic', effects: module.manifest.effects === 'read_only' ? 'read_only' : 'writes_host', ports, ...(context ? { environment: structuredClone(context.environment) } : {}), baselineSequence });
    }
    if (refs.size > 128) fail(409, 'workflow_input_limit', 'capability', 'This workflow exceeds the current run input-reference limit.');
    const order: number[] = [], remaining = new Set(instances.map((_, index) => index));
    while (remaining.size) {
      const ready = [...remaining].find(index => instances[index]!.dependencies.every(dependency => order.includes(dependency)));
      if (ready === undefined) fail(409, 'workflow_dependency_invalid', 'validation', 'Frozen dependencies cannot be ordered.');
      order.push(ready); remaining.delete(ready);
    }
    const ordered = order.map(index => ({ ...instances[index]!, dependencies: instances[index]!.dependencies.map(dependency => order.indexOf(dependency)) }));
    for (const instance of ordered) instance.contract = nodeContract({ instancePath: instance.instancePath, planning: instance.planning!, target: instance.target, effects: instance.effects!, ports: instance.ports!, dependencyPaths: instance.dependencies.map(dependency => ordered[dependency]!.instancePath) });
    return { binding, snapshot, refs: [...refs.values()], instances: ordered, inputs: [...supplied.values()] };
  }

  async submit(actor: Actor, input: WorkflowRunSubmit, options: WorkflowRunOptions = {}): Promise<DesignWorkflowRun> {
    assertContract('DesignWorkflowRunSubmit', input);
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must submit a workflow.');
    [input.snapshotId, input.bindingId, input.boardId, input.clientRequestId].forEach(stableIdentity);
    if (!Number.isSafeInteger(input.expectedBoardRevision) || input.expectedBoardRevision < 0) fail(400, 'workflow_run_invalid', 'validation', 'A board revision is required.');
    const binding = this.service.store.require<FrozenBindings>('design_binding_snapshot', input.bindingId);
    this.model?.authorize(actor, binding.conversationId);
    await this.requireSelected(binding.conversationId);
    this.service.project(actor, binding.projectId);
    if (binding.principalId !== actor.principalId || binding.snapshotId !== input.snapshotId) fail(403, 'workflow_binding_forbidden', 'auth', 'Bindings do not belong to this user and workflow snapshot.');
    const key = recordKey(binding.conversationId, actor.principalId, input.clientRequestId);
    const identity = canonicalJson(options.inputs?.length ? { ...input, inputs: options.inputs } : input);
    const replay = this.service.store.get<{ identity: string; runId: string }>('design_workflow_run_receipt', key);
    if (replay) { if (replay.identity !== identity) fail(409, 'workflow_request_conflict', 'conflict', 'Request identity already accepted another workflow.'); await this.startSupervisor(freezeWorkflow(this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', replay.runId)), key); return this.read(actor, replay.runId); }
    const prepared = await this.prepare(actor, input, options.inputs);
    return this.admit(actor, prepared, input, identity, key, 'design_workflow_run_receipt');
  }

  private async admit(actor: Extract<Actor, { kind: 'user' }>, prepared: PreparedWorkflowRun, input: WorkflowRunSubmit, identity: string, key: string, bucket: string, extra: Partial<WorkflowExecutionRecord> = {}, previousRunId?: string): Promise<DesignWorkflowRun> {
    if (!this.tasks) fail(503, 'workflow_runtime_unavailable', 'capability', 'Workflow execution requires the Durable task extension.');
    await this.requireSelected(prepared.binding.conversationId, prepared.instances.some(instance => instance.planning === 'adaptive'));
    const record = this.service.store.transaction(() => {
      this.bindings.assertCurrent(actor, prepared.binding);
      const old = this.service.store.get<{ identity: string; runId: string }>(bucket, key);
      if (old) {
        if (old.identity !== identity) fail(409, 'workflow_request_conflict', 'conflict', 'Request identity accepted different inputs.');
        return this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', old.runId);
      }
      const board = this.service.board(actor, input.boardId);
      if (board.revision !== input.expectedBoardRevision) fail(409, 'board_revision_conflict', 'conflict', 'Board changed before workflow admission.');
      const runId = id(), acceptedAt = now(), projectId = prepared.binding.projectId;
      const intent = { clientRequestId: input.clientRequestId, intent: '执行已保存的设计工作流。', boardId: input.boardId, expectedBoardRevision: input.expectedBoardRevision, inputArtifactRefs: prepared.refs, selectionRefs: [], annotations: [], ...(previousRunId ? { previousRunId } : {}) };
      const graph = new DesignResourceGraph(this.service.store, (actor, projectId) => { this.service.project(actor, projectId); }, this.service.artifacts);
      const run: RunRecord = { durable: true, projectId, principalId: actor.principalId, bundle: this.service.bundle, modelState: 'not_started', metrics: { modelTurns: 0, invalidToolCalls: 0 }, run: { runId, conversationId: prepared.binding.conversationId, acceptedAt, phase: 'accepted', outcome: null, revision: 0, eventCursor: this.service.store.cursor(prepared.binding.conversationId), frozenInput: graph.freezeRunIntent(actor, projectId, intent), frozenInputRefs: prepared.refs, selectedTarget: prepared.instances[0]!.target, executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] } } };
      const view: DesignWorkflowRun = { workflowRunId: runId, projectId, runId, snapshot: prepared.snapshot, inputRefs: prepared.refs, bindingSnapshotId: prepared.binding.bindingId, bindings: structuredClone(prepared.binding.bindings), ...runInputs(prepared.inputs), nodeExecutions: [], createdAt: acceptedAt };
      assertContract('DesignWorkflowRun', view);
      const value: WorkflowExecutionRecord = { view, binding: prepared.binding, instances: prepared.instances, lineageInstances: prepared.instances, ...extra, ...(prepared.inputs.length ? { runtimeInputs: prepared.inputs } : {}) };
      this.service.store.put('run', runId, run);
      this.service.store.put('durable_active_run', prepared.binding.conversationId, runId);
      this.service.store.put('design_workflow_run', runId, value);
      this.service.store.put(bucket, key, { identity, runId });
      this.service.store.put('design_workflow_pending_start', runId, { frozen: freezeWorkflow(value), requestId: key } satisfies PendingSupervisorStart);
      this.service.store.append(prepared.binding.conversationId, 'run.accepted', this.service.receipt(run.run), runId);
      return value;
    });
    await this.startSupervisor(freezeWorkflow(record), key);
    return this.read(actor, record.view.runId);
  }

  /** Creates a new execution snapshot containing only explicitly changed nodes and their executable downstream branch. */
  async rerun(actor: Actor, input: WorkflowPartialRerunSubmit, options: WorkflowRunOptions = {}): Promise<DesignWorkflowRun> {
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user must rerun a workflow.');
    [input.sourceWorkflowRunId, input.snapshotId, input.bindingId, input.boardId, input.clientRequestId].forEach(stableIdentity);
    if (!Number.isSafeInteger(input.expectedBoardRevision) || input.expectedBoardRevision < 0) fail(400, 'workflow_run_invalid', 'validation', 'A board revision is required.');
    if (input.fromInstancePaths && (!Array.isArray(input.fromInstancePaths) || input.fromInstancePaths.length > 64)) fail(400, 'workflow_rerun_invalid', 'validation', 'Partial rerun paths are invalid.');
    const requested = [...new Set((input.fromInstancePaths ?? []).map(path => { if (!Array.isArray(path) || !path.length || path.length > 16) fail(400, 'workflow_rerun_invalid', 'validation', 'Every partial rerun path must identify one instance.'); path.forEach(stableIdentity); return pathKey(path); }))].sort();
    const sourceRun = this.service.getRun(actor, input.sourceWorkflowRunId).run;
    this.model?.authorize(actor, sourceRun.conversationId);
    const binding = this.service.store.require<FrozenBindings>('design_binding_snapshot', input.bindingId);
    this.model?.authorize(actor, binding.conversationId);
    await this.requireSelected(binding.conversationId);
    const source = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', input.sourceWorkflowRunId);
    const key = recordKey(input.sourceWorkflowRunId, actor.principalId, input.clientRequestId);
    // Identity covers the effective inputs, so omitting them and re-sending the defaults are the same request.
    const inputs = this.rerunInputs(source, input.snapshotId, options.inputs);
    const identity = canonicalJson({ snapshotId: input.snapshotId, bindingId: input.bindingId, boardId: input.boardId, expectedBoardRevision: input.expectedBoardRevision, requested, ...(inputs.length ? { inputs } : {}) });
    const replay = this.service.store.get<{ identity: string; runId: string }>('design_workflow_rerun_receipt', key);
    if (replay) { if (replay.identity !== identity) fail(409, 'workflow_request_conflict', 'conflict', 'Request identity already accepted another partial rerun.'); await this.startSupervisor(freezeWorkflow(this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', replay.runId)), key); return this.read(actor, replay.runId); }
    const prepared = await this.prepare(actor, input, inputs);
    if (source.view.projectId !== prepared.binding.projectId || source.view.snapshot.workflowId !== prepared.snapshot.workflowId) fail(409, 'workflow_rerun_source_invalid', 'conflict', 'Partial rerun must preserve the workflow and project identity.');
    const projectId = prepared.binding.projectId;
    const sourceLineage = source.lineageInstances ?? source.instances;
    const oldByPath = new Map(sourceLineage.map((instance, index) => [pathKey(instance.instancePath), { instance, index }]));
    const nextByPath = new Map(prepared.instances.map((instance, index) => [pathKey(instance.instancePath), { instance, index }]));
    for (const path of requested) if (!nextByPath.has(path)) fail(409, 'workflow_rerun_path_missing', 'conflict', 'A selected partial rerun instance is absent from the frozen snapshot.');
    const changed = new Set<number>();
    for (const [index, instance] of prepared.instances.entries()) {
      const previous = oldByPath.get(pathKey(instance.instancePath));
      if (!previous || instanceSignature(instance, prepared.instances) !== instanceSignature(previous.instance, sourceLineage) || requested.includes(pathKey(instance.instancePath))) changed.add(index);
    }
    if (!changed.size) fail(409, 'workflow_rerun_no_changes', 'conflict', 'Select a step or freeze a changed workflow before requesting a partial rerun.');
    const expand = () => {
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const [index, instance] of prepared.instances.entries()) if (!changed.has(index) && instance.dependencies.some(dependency => changed.has(dependency))) { changed.add(index); expanded = true; }
      }
    };
    expand();
    const store = this.service.store, allExecutions = store.all<ExecutionRecord>('execution');
    const reusedByPath = new Map((source.rerun?.reusedInstances ?? []).map(value => [pathKey(value.instancePath), value]));
    const evidence = (path: string[]) => {
      const key = pathKey(path), reused = reusedByPath.get(key);
      if (reused) { const ids = new Set(reused.sourceExecutionIds); return allExecutions.filter(value => ids.has(value.submit.executionId)); }
      const index = source.instances.findIndex(instance => pathKey(instance.instancePath) === key);
      return instanceExecutions(store, sourceRun.runId, index, allExecutions);
    };
    const authoritative = (records: ExecutionRecord[]) => records.filter(value => {
      if (!receiptVerified(value)) return false;
      const workflow = store.get<WorkflowExecutionRecord>('design_workflow_run', value.submit.runId);
      const index = workflow?.instances.findIndex((_, candidate) => instanceExecutions(store, value.submit.runId, candidate, [value]).length > 0) ?? -1;
      const plan = this.service.progress.record(value.submit.runId), stepId = nodeStepId(store, value.submit.runId, index, plan);
      return nodeCompleted(store, value.submit.runId, index, value.submit.executionId);
    });
    // Typed-data cache check: an unchanged upstream feeds new work only while its recorded computation still holds.
    const invalidations: Array<{ instancePath: string[]; reason: CacheInvalidation }> = [];
    for (;;) {
      for (const index of changed) if (evidence(prepared.instances[index]!.instancePath).some(unresolvedExecution)) fail(409, 'workflow_rerun_reconciliation_required', 'execution', 'Reconcile unknown effects before rerunning this branch.');
      const boundary = new Set<number>();
      for (const index of changed) for (const dependency of prepared.instances[index]!.dependencies) if (!changed.has(dependency)) boundary.add(dependency);
      let widened = false;
      for (const index of boundary) {
        const instance = prepared.instances[index]!, records = evidence(instance.instancePath);
        if (records.some(unresolvedExecution)) fail(409, 'workflow_rerun_reconciliation_required', 'execution', 'Reconcile unknown upstream effects before dependent work.');
        const successful = authoritative(records);
        if (!successful.length) fail(409, 'workflow_rerun_dependency_unverified', 'execution', 'A retained upstream dependency has no authoritative successful evidence.');
        if (instance.effects !== 'read_only') {
          // A prior host write is history; only a fresh content observation taken after it can let new work depend on it.
          if (!this.baselines.verifiedAfterWrite(projectId, instance.target, successful.at(-1)!.submit.executionId)) fail(409, 'workflow_rerun_host_effect_required', 'execution', 'A prior host effect cannot satisfy a new run without a verified content baseline and environment observation.');
        } else {
          // Execution-only (depends_on) predecessors are history; only data they feed must still be a valid computation.
          const feedsData = prepared.instances.some((next, nextIndex) => changed.has(nextIndex) && next.ports?.inputs.some(port => port.source.kind === 'binding' && pathKey(port.source.sourcePath) === pathKey(instance.instancePath)));
          if (feedsData) {
            const recorded = this.findOutputs(instance.instancePath, successful.map(value => value.submit.executionId));
            const moduleContentHash = instance.moduleRef ? this.modules.read(actor, instance.moduleRef).contentHash : null;
            const reason = this.cacheReason(actor, sourceRun.runId, instance, recorded);
            if (reason) { changed.add(index); invalidations.push({ instancePath: structuredClone(instance.instancePath), reason }); widened = true; continue; }
          }
        }
        const refs = [...new Map(successful.flatMap(value => [...value.snapshot.artifactRefs, ...(value.result?.report?.dataArtifactRef ? [value.result.report.dataArtifactRef] : [])]).map(ref => [canonicalJson(ref), ref])).values()];
        for (const ref of refs) { try { this.modules.verifyArtifact(actor, projectId, ref); } catch { fail(409, 'workflow_rerun_artifact_unavailable', 'execution', 'A retained upstream artifact is unavailable or unauthorized.'); } }
      }
      if (!widened) break;
      expand();
    }
    if (sourceRun.phase !== 'terminal') fail(409, 'workflow_rerun_source_active', 'busy', 'The source workflow must settle before a partial rerun.');
    const selected = [...changed].sort((left, right) => left - right);
    const selectedIndex = new Map(selected.map((value, index) => [value, index]));
    const instances = selected.map(index => {
      const instance = prepared.instances[index]!, dependencies = instance.dependencies.filter(dependency => changed.has(dependency)).map(dependency => selectedIndex.get(dependency)!);
      // The outer contract still names every accepted dependency path, including reused upstream results.
      return { ...instance, dependencies };
    });
    const reusedInstances: ReusedWorkflowInstance[] = [];
    for (const [index, instance] of prepared.instances.entries()) {
      if (changed.has(index)) continue;
      const successful = authoritative(evidence(instance.instancePath));
      if (!successful.length) continue;
      const artifactRefs = [...new Map(successful.flatMap(value => value.snapshot.artifactRefs).map(ref => [canonicalJson(ref), ref])).values()];
      let available = true;
      for (const ref of artifactRefs) { try { this.modules.verifyArtifact(actor, projectId, ref); } catch { available = false; break; } }
      if (available) reusedInstances.push({ instancePath: structuredClone(instance.instancePath), sourceExecutionIds: successful.map(value => value.submit.executionId), artifactRefs });
    }
    return this.admit(actor, { ...prepared, instances }, input, identity, key, 'design_workflow_rerun_receipt', { lineageInstances: prepared.instances, rerun: { sourceWorkflowRunId: sourceRun.runId, invalidatedInstancePaths: instances.map(value => structuredClone(value.instancePath)), reusedInstances, ...(invalidations.length ? { invalidations } : {}) } }, sourceRun.runId);
  }

  /**
   * Explicit recovery rebinding after a reconnect. The same documents (identity and lifecycle generation)
   * must be re-authorized; a different document requires a new run instead of a silent redirect.
   */
  async rebind(actor: Actor, runId: string, bindingId: string, clientRequestId: string): Promise<DesignWorkflowRun> {
    [runId, bindingId, clientRequestId].forEach(stableIdentity);
    const run = this.service.getRun(actor, runId);
    if (actor.kind !== 'user' || run.principalId !== actor.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can rebind this workflow.');
    const key = recordKey(runId, clientRequestId);
    const result = this.service.store.transaction(() => {
      const prior = this.service.store.get<{ bindingId: string }>('design_workflow_rebind_receipt', key);
      if (prior) { if (prior.bindingId !== bindingId) fail(409, 'workflow_request_conflict', 'conflict', 'Request identity already rebound another binding.'); return this.read(actor, runId); }
      const record = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
      const phase = this.service.store.require<RunRecord>('run', runId).run.phase;
      if (phase === 'terminal') fail(409, 'workflow_rebind_conflict', 'conflict', 'Settled workflow tasks require a new supervisor.');
      const next = this.service.store.require<FrozenBindings>('design_binding_snapshot', bindingId);
      if (next.principalId !== actor.principalId || next.projectId !== record.view.projectId || next.snapshotId !== record.view.snapshot.snapshotId || next.conversationId !== record.binding.conversationId) fail(403, 'workflow_binding_forbidden', 'auth', 'The new binding does not belong to this workflow run.');
      this.bindings.assertCurrent(actor, next);
      for (const original of record.binding.bindings) {
        const renewed = next.bindings.find(value => value.roleId === original.roleId && canonicalJson(value.instancePath ?? []) === canonicalJson(original.instancePath ?? []));
        if (!renewed || targetIdentity(renewed.target) !== targetIdentity(original.target) || generation(renewed.target) !== generation(original.target))
          fail(409, 'workflow_rebind_target_changed', 'conflict', 'A reopened or different document cannot continue an accepted run; submit a rerun instead.');
      }
      this.service.store.put('design_workflow_run', runId, { ...record, activeBinding: next, rebindings: [...(record.rebindings ?? []), { bindingId, clientRequestId, at: now() }] } satisfies WorkflowExecutionRecord);
      this.service.store.put('design_workflow_rebind_receipt', key, { bindingId });
      return this.read(actor, runId);
    });
    if (!this.tasks) fail(503, 'workflow_runtime_unavailable', 'capability', 'Workflow execution requires Durable tasks.');
    const record = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
    await this.tasks.rebind(record.binding.conversationId, runId, JSON.parse(JSON.stringify(record.activeBinding)), clientRequestId);
    return result;
  }

  async stop(actor: Actor, runId: string): Promise<void> {
    const run = this.service.getRun(actor, runId);
    if (actor.kind !== 'user' || actor.principalId !== run.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can stop this workflow.');
    if (!this.tasks) fail(503, 'workflow_runtime_unavailable', 'capability', 'Workflow execution requires Durable tasks.');
    await this.tasks.stop(run.run.conversationId, runId);
  }

  /** Output record produced by one of the given executions, wherever that execution ran. */
  findOutputs(path: string[], executionIds: string[]): NodeOutputRecord | undefined {
    for (const executionId of [...executionIds].reverse()) {
      const execution = this.service.store.get<ExecutionRecord>('execution', executionId);
      const value = execution && this.service.store.get<NodeOutputRecord>('design_workflow_node_outputs', recordKey(execution.submit.runId, pathKey(path)));
      if (value?.executionId === executionId) return structuredClone(value);
    }
    return undefined;
  }

  /** Verified typed outputs of an instance in this run, or of the exact historical execution it reuses. */
  nodeOutputs(actor: Actor, runId: string, path: string[]): NodeOutputRecord | undefined {
    const record = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
    const reused = record.rerun?.reusedInstances.find(value => pathKey(value.instancePath) === pathKey(path));
    const value = this.service.store.get<NodeOutputRecord>('design_workflow_node_outputs', recordKey(runId, pathKey(path))) ?? (reused ? this.findOutputs(path, reused.sourceExecutionIds) : undefined);
    if (!value) return undefined;
    this.service.getRun(actor, value.runId);
    if (reused && value.effects === 'read_only' && value.outputs.length) {
      const instance = (record.lineageInstances ?? record.instances).find(candidate => pathKey(candidate.instancePath) === pathKey(path));
      if (!instance || this.cacheReason(actor, runId, instance, value)) fail(409, 'workflow_cache_invalid', 'execution', 'Reused output no longer has a valid full domain cache key.');
    }
    if (value.cacheKey !== cacheKey(value.cacheParts)) fail(409, 'workflow_output_provenance', 'execution', 'Recorded outputs no longer match their cache identity.');
    if (value.dataArtifactRef) {
      const artifact = this.modules.verifyArtifact(actor, record.view.projectId, value.dataArtifactRef);
      if (artifact.sourceExecutionId !== value.executionId || artifact.contentHash !== value.dataContentHash) fail(409, 'workflow_output_provenance', 'execution', 'Recorded outputs are not bound to their execution data.');
    }
    for (const output of value.outputs) if (output.valueHash !== portValueHash(output.schema, output.value) || !portValueValid(output.schema, output.value)) fail(409, 'workflow_output_provenance', 'execution', 'Recorded typed outputs differ from their value identity.');
    if (value.dataArtifactRef) {
      const source = this.service.store.require<WorkflowExecutionRecord>('design_workflow_run', value.runId).instances.find(instance => pathKey(instance.instancePath) === pathKey(path));
      if (!source || canonicalJson(readOutputValues(readFileSync(this.service.artifacts.path(value.dataArtifactRef)), source.ports?.outputs ?? [], path.join('/'))) !== canonicalJson(value.outputs)) fail(409, 'workflow_output_provenance', 'execution', 'Recorded port values differ from their producer artifact.');
    }
    return structuredClone(value);
  }

  /** Exact upstream values for bound inputs; literals and public inputs are already frozen in parameters. */
  resolveInputs(actor: Actor, runId: string, instance: WorkflowRunInstance): { values: JsonObject; inputs: CacheParts['inputs'] } {
    const values: JsonObject = {}, inputs: CacheParts['inputs'] = [], where = instance.instancePath.join('/');
    for (const port of instance.ports?.inputs ?? []) {
      if (port.source.kind !== 'binding') { inputs.push({ portId: port.portId, schema: port.schema, valueHash: port.source.valueHash }); continue; }
      const { sourcePath, sourcePortId } = port.source;
      const value = this.nodeOutputs(actor, runId, sourcePath)?.outputs.find(output => output.portId === sourcePortId);
      if (!value) fail(409, 'workflow_input_unresolved', 'execution', `Instance ${where} input ${port.portId} has no verified upstream value.`);
      if (canonicalJson(value.schema) !== canonicalJson(port.schema)) fail(409, 'workflow_port_type_mismatch', 'validation', `Instance ${where} input ${port.portId} received a value with another schema.`);
      values[port.portId] = structuredClone(value.value);
      inputs.push({ portId: port.portId, schema: port.schema, valueHash: value.valueHash });
    }
    return { values, inputs };
  }

  /** Extracts typed outputs of one authoritative execution before any downstream instance may consume them. */
  recordOutputs(actor: Actor, runId: string, instance: WorkflowRunInstance, executionId: string, dataArtifactRef: ArtifactRef | undefined, parts: CacheParts): NodeOutputRecord {
    const store = this.service.store, key = recordKey(runId, pathKey(instance.instancePath)), where = instance.instancePath.join('/');
    const prior = store.get<NodeOutputRecord>('design_workflow_node_outputs', key);
    if (prior) { if (prior.executionId !== executionId) fail(409, 'workflow_output_conflict', 'conflict', `Instance ${where} already recorded outputs from another execution.`); if (prior.cacheKey !== cacheKey(parts) || prior.cacheKey !== cacheKey(prior.cacheParts)) fail(409, 'workflow_output_provenance', 'execution', 'Recorded output cache identity changed during recovery.'); return structuredClone(prior); }
    const record = store.require<WorkflowExecutionRecord>('design_workflow_run', runId), declared = instance.ports?.outputs ?? [];
    let outputs: PortValueRecord[] = [], dataContentHash: string | undefined;
    // Instances without declared outputs keep the previous behaviour: their report data is not a port value.
    const data = declared.length ? dataArtifactRef : undefined;
    if (data) {
      const artifact = this.modules.verifyArtifact(actor, record.view.projectId, data);
      if (artifact.sourceRunId !== runId || artifact.sourceExecutionId !== executionId) fail(409, 'workflow_output_provenance', 'execution', `Instance ${where} output data does not originate from its own execution.`);
      dataContentHash = artifact.contentHash;
      outputs = readOutputValues(readFileSync(this.service.artifacts.path(data)), declared, where);
    } else if (declared.some(port => port.consumed)) fail(409, 'workflow_output_missing', 'execution', `Instance ${where} returned no output data for its consumed ports.`);
    const value: NodeOutputRecord = { runId, instancePath: structuredClone(instance.instancePath), executionId, ...(data ? { dataArtifactRef: structuredClone(data), dataContentHash: dataContentHash! } : {}), outputs, effects: instance.effects ?? 'writes_host', cacheParts: structuredClone(parts), cacheKey: cacheKey(parts) };
    store.put('design_workflow_node_outputs', key, value);
    return structuredClone(value);
  }
}
