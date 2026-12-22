// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { canonicalJson, type JsonObject, type ArtifactRef } from '@aimo/contracts';
import type { FrozenWorkflow, HostApi, WorkflowDomainServices, WorkflowNode, WorkflowNodeResult, WorkflowState, ExecuteInput, ExecutionIntent, HostContext } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { digest, fail, CloudError } from '../store.js';
import { serviceActor } from '../durable/snapshot-adapter.js';
import { targetIncarnation, targetReference } from '../host/target-refs.js';
import { targetIdentity } from '../working-set.js';
import { moduleExecutionContext } from './executors.js';
import { assertCallWithinContract, assertContractIntact } from './node-contract.js';
import { recordKey } from './inputs.js';
import { receiptVerified, unresolvedExecution, recordNodeCall } from './node-evidence.js';
import { WorkflowRuns, type WorkflowExecutionRecord, type WorkflowRunInstance } from './runs.js';
import type { CacheParts } from './node-cache.js';

export const workflowNodeId = (path: string[]) => digest(path).slice(7, 39);
export function freezeWorkflow(record: WorkflowExecutionRecord): FrozenWorkflow {
  const { supervisorId: _supervisorId, activeBinding: _activeBinding, rebindings: _rebindings, ...accepted } = record;
  const domain = JSON.parse(JSON.stringify(accepted)) as JsonObject;
  return { runId: record.view.runId, graphHash: digest(domain), bindingRevision: record.binding.workingSetRevision,
    identity: { tenant: record.view.projectId, projectId: record.view.projectId, principalId: record.binding.principalId, conversationId: record.binding.conversationId },
    inputs: { values: JSON.parse(JSON.stringify(record.runtimeInputs ?? [])) },
    nodes: record.instances.map(instance => ({ id: workflowNodeId(instance.instancePath), dependencies: instance.dependencies.map(index => workflowNodeId(record.instances[index]!.instancePath)), target: targetReference(instance.target.deviceId, targetIncarnation(instance.target)), planning: instance.planning!, effects: instance.effects!, contract: JSON.parse(JSON.stringify(instance.contract)) as JsonObject })), domain };
}
export function createWorkflowDomainServices(service: CloudServices, host: HostApi): WorkflowDomainServices {
  const runtime = new WorkflowRuns(service), frozenRecord = (frozen: FrozenWorkflow) => {
    if (digest(frozen.domain) !== frozen.graphHash) fail(409, 'workflow_graph_changed', 'conflict', 'Workflow graph differs from its frozen identity.');
    const record = frozen.domain as unknown as WorkflowExecutionRecord;
    if (record.view.runId !== frozen.runId || record.binding.principalId !== frozen.identity.principalId || record.binding.conversationId !== frozen.identity.conversationId || record.view.projectId !== frozen.identity.projectId || record.binding.workingSetRevision !== frozen.bindingRevision) fail(409, 'workflow_identity_changed', 'auth', 'Workflow identity differs from its frozen binding.');
    return record;
  };
  const instanceOf = (frozen: FrozenWorkflow, node: WorkflowNode): WorkflowRunInstance => {
    const instance = frozenRecord(frozen).instances.find(value => workflowNodeId(value.instancePath) === node.id);
    if (!instance || !instance.contract || canonicalJson(instance.contract) !== canonicalJson(node.contract) || node.target !== targetReference(instance.target.deviceId, targetIncarnation(instance.target))) fail(409, 'workflow_contract_changed', 'conflict', 'Workflow node differs from its frozen contract.');
    assertContractIntact(instance.contract); return instance;
  };
  const partsOf = (frozen: FrozenWorkflow, instance: WorkflowRunInstance, environment: CacheParts['environment']): CacheParts => {
    const resolved = runtime.resolveInputs(serviceActor(frozen.identity), frozen.runId, instance);
    return { planning: instance.planning!, moduleRef: instance.moduleRef ?? null, moduleContentHash: instance.moduleRef ? runtime.modules.read(serviceActor(frozen.identity), instance.moduleRef).contentHash : null,
      parameters: { ...instance.parameters, ...resolved.values }, inputs: resolved.inputs, environment, target: targetIdentity(instance.target), contentBaseline: runtime.baselines.current(frozen.identity.projectId, instance.target)?.contentHash ?? null };
  };
  const services: WorkflowDomainServices = {
    ownsExecution(executionId) { const record = service.store.get<ExecutionRecord>('execution', executionId); return !!record && !!service.store.get('design_workflow_run', record.submit.runId); },
    async validate(frozen, node) {
      const instance = instanceOf(frozen, node), actor = serviceActor(frozen.identity);
      service.getRun(actor, frozen.runId);
      try { runtime.bindings.assertCurrent(actor, runtime.activeBinding(frozen.runId)); } catch (error) { if (error instanceof CloudError) throw new Error(error.error.code + ':' + error.message); throw error; }
      // Task failures cross the Durable boundary as text; retain the native-edit refusal identity.
      if (instance.effects === 'writes_host' && instance.baselineSequence !== undefined && runtime.baselines.externalEditSince(frozen.identity.projectId, instance.target, instance.baselineSequence)) throw new Error('native_baseline_conflict:The document was edited externally after workflow admission.');
      for (const ref of frozenRecord(frozen).view.inputRefs) runtime.modules.verifyArtifact(actor, frozen.identity.projectId, ref);
    },
    async prepare(frozen, node) {
      const instance = instanceOf(frozen, node), actor = serviceActor(frozen.identity), resolved = runtime.resolveInputs(actor, frozen.runId, instance);
      const module = runtime.modules.read(actor, instance.moduleRef!);
      const observation = await service.devices.discover(instance.target.deviceId, instance.target), environment = moduleExecutionContext(module, observation, instance.target);
      if (!environment) fail(409, 'workflow_environment_unavailable', 'capability', 'Workflow execution needs a current environment observation.');
      const prepared = runtime.modules.executors.prepare(actor, frozen.runId, instance.instancePath, instance.moduleRef!, { ...instance.parameters, ...resolved.values }, environment);
      assertCallWithinContract(instance.contract!, prepared.call, instance.target, observation.capabilities);
      const call = prepared.call;
      if (call.kind === 'compose') fail(409, 'workflow_executor_unavailable', 'capability', 'Compose modules require a registered workflow adapter.');
      const executable: ExecuteInput['call'] = call.kind === 'code' ? { kind: 'code', lane: call.lane, description: instance.title, codeArtifactRef: call.codeArtifactRef, source: readFileSync(service.artifacts.path(call.codeArtifactRef), 'utf8'),
        ...(call.supportFiles?.length ? { supportFiles: call.supportFiles.map(file => ({ path: file.path, artifactRef: file.artifactRef, source: readFileSync(service.artifacts.path(file.artifactRef), 'utf8') })) } : {}) }
        : call.kind === 'operation' ? { kind: 'operation', name: call.name, version: call.version, parameters: call.parameters ?? {} }
        : { kind: 'sequence', steps: call.steps.map(value => { if (value.kind !== 'operation') fail(409, 'workflow_executor_unavailable', 'capability', 'Mixed code sequences need a registered adapter.'); return { kind: 'operation' as const, name: value.name, version: value.version, parameters: value.parameters ?? {} }; }) };
      return { input: { targetRef: node.target, call: executable, ...(prepared.bindings.length ? { inputBindings: prepared.bindings } : {}) }, cacheParts: JSON.parse(JSON.stringify(partsOf(frozen, instance, environment.environment))) as JsonObject };
    },
    async adaptive(frozen, node) {
      const instance = instanceOf(frozen, node), resolved = runtime.resolveInputs(serviceActor(frozen.identity), frozen.runId, instance);
      return { targetRef: node.target, inputRefs: frozenRecord(frozen).view.inputRefs,
        purpose: `Execute workflow node ${instance.title}. Frozen contract: ${canonicalJson(instance.contract)}. Typed inputs: ${canonicalJson({ ...instance.parameters, ...resolved.values })}. Produce consumed output ports as an execution-owned JSON artifact {"outputs":{"portId":value}}. Report only this node's result.` };
    },
    async finish(frozen, node, executionIds, cacheParts) {
      const instance = instanceOf(frozen, node), actor = serviceActor(frozen.identity), records = executionIds.map(id => service.store.require<ExecutionRecord>('execution', id));
      const successful = records.filter(receiptVerified);
      if (!successful.length || records.some(record => record.submit.runId !== frozen.runId || unresolvedExecution(record))) fail(409, 'workflow_output_provenance', 'execution', 'Workflow result lacks its own successful, complete ledger evidence.');
      const parts = node.planning === 'adaptive' ? partsOf(frozen, instance, null) : cacheParts as unknown as CacheParts;
      const declared = instance.ports?.outputs ?? [];
      const data = declared.length ? [...successful].reverse().find(record => record.result?.report?.dataArtifactRef) : undefined;
      const execution = data ?? successful.at(-1)!, artifact = data?.result?.report?.dataArtifactRef;
      const outputs = runtime.recordOutputs(actor, frozen.runId, instance, execution.submit.executionId, artifact, parts);
      const artifacts = [...new Map(successful.flatMap(record => [...record.snapshot.artifactRefs, ...(record.result?.report?.dataArtifactRef ? [record.result.report.dataArtifactRef] : [])]).map(ref => [canonicalJson(ref), ref])).values()];
      for (const ref of artifacts) {
        const metadata = runtime.modules.verifyArtifact(actor, frozen.identity.projectId, ref);
        if (metadata.sourceRunId !== frozen.runId || !executionIds.includes(metadata.sourceExecutionId ?? '')) fail(409, 'workflow_output_provenance', 'execution', 'Workflow artifact was produced by another execution.');
      }
      const ledger = await host.executions.get(frozen.identity, successful.at(-1)!.submit.executionId);
      if (!ledger.ok) throw new Error(ledger.error.message);
      return { executionIds, artifacts, outputs: JSON.parse(JSON.stringify(outputs)) as JsonObject, ...(ledger.value.receipt ? { receipt: ledger.value.receipt } : {}) };
    },
    bind(runId, taskId, nodeId) {
      service.store.put('durable_task_run', taskId, runId);
      const record = service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
      if (nodeId) {
        const index = record.instances.findIndex(instance => workflowNodeId(instance.instancePath) === nodeId);
        service.store.put('design_workflow_node_step', recordKey(runId, index), { stepId: taskId, workPackageId: runId });
        recordNodeCall(service.store, runId, index, 'workflow:' + nodeId);
      }
    },
    project(state) {
      const frozen = frozenRecord(state.frozen), runId = state.frozen.runId;
      service.store.transaction(() => {
        const prior = service.store.get<WorkflowExecutionRecord>('design_workflow_run', runId);
        service.store.put('design_workflow_run', runId, { ...frozen, ...(state.activeBinding ? { activeBinding: state.activeBinding as unknown as WorkflowExecutionRecord['activeBinding'], rebindings: state.rebindings } : prior?.activeBinding ? { activeBinding: prior.activeBinding, rebindings: prior.rebindings } : {}), supervisorId: state.supervisorId });
        service.store.put('design_workflow_task_projection', runId, state);
        for (const [id, node] of Object.entries(state.nodes)) {
          services.bind(runId, String(node.taskId), id);
          if (node.result) {
            const index = frozen.instances.findIndex(instance => workflowNodeId(instance.instancePath) === id);
            service.store.put('design_workflow_node_result', recordKey(runId, index), node.result);
            service.store.put('design_workflow_node_outputs', recordKey(runId, canonicalJson(frozen.instances[index]!.instancePath)), node.result.outputs);
          }
        }
        const run = service.store.get<RunRecord>('run', runId);
        if (!run) return;
        const executions = service.store.all<ExecutionRecord>('execution').filter(value => value.submit.runId === runId);
        const signature = canonicalJson({ state, executions: executions.map(value => ({ id: value.submit.executionId, revision: value.snapshot.revision, result: value.result?.snapshot.revision ?? null })) }), last = service.store.get<string>('design_workflow_projection_revision', runId);
        if (signature === last) return;
        run.durable = true; run.run.revision++; run.modelState = 'stopped'; run.run.cancelSummary.modelStopped = true;
        const openEffects = executions.some(value => !value.result || value.snapshot.outcome === 'unknown' || value.snapshot.resultCompleteness !== 'complete');
        run.run.phase = state.abortRequested || state.state === 'aborted' ? openEffects ? 'cancelling' : state.state === 'aborted' ? 'terminal' : 'cancelling' : state.state === 'running' ? 'running' : 'terminal';
        run.run.outcome = state.state === 'completed' ? 'succeeded' : state.state === 'failed' ? 'failed' : state.state === 'aborted' ? executions.every(value => value.result && value.snapshot.outcome !== 'unknown' && value.snapshot.resultCompleteness === 'complete') ? 'cancelled' : 'abandoned' : null;
        if (state.abortRequested || state.state === 'aborted') {
          run.run.cancelSummary.requested = true;
          run.run.cancelSummary.executions = executions.map(value => ({ executionId: value.submit.executionId, cancelState: value.snapshot.cancelState, terminalConfirmed: !!value.result && value.snapshot.outcome !== 'unknown' && value.snapshot.resultCompleteness === 'complete' }));
        }
        if (state.state === 'failed') {
          const failure = executions.find(value => value.result && value.snapshot.outcome !== 'succeeded'), reason = failure?.snapshot.error?.code ?? failure?.result?.report?.code ?? Object.values(state.nodes).find(node => node.error)?.error ?? 'workflow_nodes_failed';
          const nativeConflict = !failure && reason.startsWith('native_baseline_conflict:');
          run.run.error = { code: nativeConflict ? 'native_baseline_conflict' : failure?.result?.sourceEvidence === 'not_dispatched' ? 'workflow_node_not_dispatched' : 'workflow_node_failed', category: nativeConflict ? 'conflict' : 'execution', message: reason, retryPolicy: 'reconcile_first', traceId: runId };
        }
        if (run.run.phase !== 'terminal') run.run.outcome = null;
        run.run.artifactRefs = [...new Map(Object.values(state.nodes).flatMap(node => node.result?.artifacts ?? []).map(ref => [canonicalJson(ref), ref])).values()];
        service.store.put('run', runId, run); service.store.put('design_workflow_projection_revision', runId, signature);
        service.store.append(run.run.conversationId, run.run.phase === 'terminal' ? 'run.finished' : 'run.stateChanged', service.receipt(run.run), runId);
      });
    },
    async checkAdaptive(context, binding, intent) {
      try {
        const state = service.store.require<WorkflowState>('design_workflow_task_projection', binding.runId), node = state.frozen.nodes.find(value => value.id === binding.nodeId);
        if (!node || state.state !== 'running' || ['tenant', 'principalId', 'projectId', 'conversationId'].some(key => context[key as keyof HostContext] !== state.frozen.identity[key as keyof typeof state.frozen.identity])) return false;
        await services.validate(state.frozen, node);
        const effects = (intent.normalizedCommand as unknown as { affectedTargets?: { targetRef: string; write: boolean }[] }).affectedTargets;
        return !!effects?.length && effects.every(effect => effect.targetRef === node.target && (!effect.write || node.effects === 'writes_host')) && !(intent.input.call.kind === 'operation' && intent.input.call.managedOutput);
      } catch { return false; }
    },
  };
  return services;
}

export async function openWorkflowSession(..._args: unknown[]): Promise<never> { fail(410, 'runtime_unsupported', 'capability', 'Saved workflows execute as Durable tasks.'); }
