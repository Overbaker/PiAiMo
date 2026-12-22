// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineTask, type ConversationId, type JsonObject, type TaskId, type TaskRuntime, type TaskOutcome } from '@earendil-works/pi-durable';
import type { HostApi, FrozenWorkflow, WorkflowNode, WorkflowNodeResult, WorkflowState, ExecutionIntent, HostResult, WorkflowDomainServices } from '@aimo/host-api';
import { WorkflowRunsDoc } from './documents.js';
import { scheduleGraph } from './graph.js';

const unwrap = <T>(value: HostResult<T>): T => { if (!value.ok) throw new Error(value.error.code + ':' + value.error.message); return value.value; };
type Input = { frozen: FrozenWorkflow; node: WorkflowNode; dependencies: number[]; predecessor?: number; parentId: number };
export type NodeCheckpoint = { [P in 'dependencies' | 'prepare' | 'dispatch' | 'reconcile' | 'adaptive' | 'adaptive_reconcile']: { phase: P; poll?: number; intent?: ExecutionIntent; cacheParts?: JsonObject; workerId?: number; executionId?: string; executions?: { identityKey: string; commandDigest: string; executionId?: string }[]; usage?: JsonObject } }['dependencies' | 'prepare' | 'dispatch' | 'reconcile' | 'adaptive' | 'adaptive_reconcile'];
type Runtime = TaskRuntime<Input, NodeCheckpoint, WorkflowNodeResult, object>;
const current = async (runtime: Runtime, context: Parameters<Runtime['commit']>[1]) => runtime.snapshot(WorkflowRunsDoc, runtime.conversationId, context);
export function createWorkflowTasks(host: HostApi, services: WorkflowDomainServices) {
  const publish = async (runtime: Runtime, context: Parameters<Runtime['commit']>[1]) => {
    const record = await runtime.getTask(runtime.taskId, context), doc = await current(runtime, context), state = doc?.runs[(record?.input as unknown as Input).frozen.runId];
    if (state) services.project(state);
  };
  const update = async (runtime: Runtime, input: Input, state: WorkflowState['nodes'][string]['state'], context: Parameters<Runtime['commit']>[1], extra: Partial<WorkflowState['nodes'][string]> = {}) => {
    await runtime.commit(async tx => { Object.assign((await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[input.frozen.runId]!.nodes[input.node.id]!, { state, ...extra }); }, context);
    await publish(runtime, context);
  };
  const finish = async (runtime: Runtime, input: Input, outcome: TaskOutcome<WorkflowNodeResult>, context: Parameters<Runtime['commit']>[1]) => {
    await runtime.commit(async tx => {
      Object.assign((await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[input.frozen.runId]!.nodes[input.node.id]!, { state: outcome.status === 'completed' ? 'completed' : outcome.status === 'aborted' ? 'aborted' : 'failed', ...(outcome.result ? { result: outcome.result } : {}), ...(outcome.status === 'failed' ? { error: outcome.error.message } : {}) });
      return { status: 'terminal', outcome };
    }, context);
    services.project((await current(runtime, context))!.runs[input.frozen.runId]!);
  };
  const workerExecutions = async (input: Input, workerId: number, runtime: Runtime, context: Parameters<Runtime['commit']>[1]) => {
    const intents = await runtime.snapshot(IntentsDoc, input.parentId as ConversationId, context), executions: NonNullable<NodeCheckpoint['executions']> = [];
    for (const [identityKey, intent] of Object.entries(intents?.intents ?? {})) {
      const producer = await runtime.getTask(Number(intent.taskId) as TaskId, context);
      if (!producer?.conversationId) continue;
      let owner: number | undefined;
      await runtime.commit(async tx => { owner = Number((await tx.conversation(producer.conversationId!))?.owner?.taskId); }, context);
      if (!owner) continue;
      const worker = await runtime.getTask(owner as TaskId, context);
      if (worker?.kind !== 'aimo.worker' || worker.owner !== workerId) continue;
      const execution = unwrap(await host.executions.byIdentity(input.frozen.identity, identityKey));
      executions.push({ identityKey, commandDigest: intent.commandDigest, ...(execution ? { executionId: execution.executionId } : {}) });
    }
    return executions;
  };
  const node = defineTask<Input, NodeCheckpoint, WorkflowNodeResult>({ name: 'aimo.workflow_node', version: 1, initial: () => ({ phase: 'dependencies' }), phases: {
    async dependencies(task, runtime, context) {
      services.bind(task.input.frozen.runId, String(runtime.taskId), task.input.node.id);
      for (const id of task.input.dependencies) {
        const settled = await runtime.waitForTask(id as TaskId, context);
        if (settled.state.outcome.status !== 'completed') return finish(runtime, task.input, { status: 'failed', error: { message: 'workflow_dependency_failed' } }, context);
      }
      await runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'prepare' } }), context);
    },
    async prepare(task, runtime, context) {
      try {
        services.bind(task.input.frozen.runId, String(runtime.taskId), task.input.node.id);
        await services.validate(task.input.frozen, task.input.node);
        const prior = task.input.predecessor ? (await runtime.outcomes([task.input.predecessor as TaskId<WorkflowNodeResult>], context))[0] : undefined;
        const predecessor = prior?.status === 'completed' ? prior.result : undefined;
        if (task.input.node.planning === 'adaptive') {
          if (!(await runtime.agent(context)).extensions.some(extension => extension.name === 'workers')) throw new Error('workflow_workers_not_selected');
          const pack = await services.adaptive(task.input.frozen, task.input.node, predecessor), workers = host.workers;
          if (!workers?.supervise) throw new Error('workflow_workers_unavailable');
          const model = workers.resolve('workerStrong', task.input.frozen.identity);
          if (!model) throw new Error('worker_model_role_unavailable:workerStrong');
          const status = await runtime.snapshot(StatusDoc, runtime.conversationId, context);
          await runtime.commit(async tx => {
            const run = (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.frozen.runId]!;
            const id = await workers.supervise!(tx, { identity: task.input.frozen.identity, run: task.input.frozen.runId, stopRevision: status?.stopRevision ?? 0, models: [model],
              packages: [{ deadline: runtime.now() + (workers.limits.taskTimeoutMs ?? 590000), id: task.input.node.id, purpose: pack.purpose, scope: [{ targetRef: pack.targetRef, role: task.input.node.effects === 'read_only' ? 'reference' : 'editable' }], inputRefs: pack.inputRefs, dependsOn: [], role: 'workerStrong', workflow: { runId: task.input.frozen.runId, nodeId: task.input.node.id } }] }, Number(runtime.taskId));
            Object.assign(run.nodes[task.input.node.id]!, { state: 'running', workerSupervisorId: id });
            return { status: 'waiting', checkpoint: { phase: 'adaptive', workerId: id }, on: [id as TaskId], policy: 'allSettled' };
          }, context);
          return;
        }
        const prepared = await services.prepare(task.input.frozen, task.input.node, predecessor);
        // Generation is supplied by the ledger, outside the workflow command identity.
        delete prepared.input.call.expectedGeneration;
        delete prepared.input.call.afterReceipt;
        const intent = unwrap(await host.admission.prepare({ ...task.input.frozen.identity, signal: runtime.signal }, { taskId: String(runtime.taskId), callId: 'workflow:' + task.input.node.id }, prepared.input));
        const effects = (intent.normalizedCommand as unknown as { affectedTargets?: { targetRef: string; write: boolean }[] }).affectedTargets;
        if (!effects?.length || effects.some(effect => effect.targetRef !== task.input.node.target || effect.write && task.input.node.effects !== 'writes_host')) throw new Error('workflow_contract_effects');
        await runtime.commit(async tx => {
          Object.assign((await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.frozen.runId]!.nodes[task.input.node.id]!, { state: 'running', identityKey: intent.identityKey });
          return { status: 'running', checkpoint: { phase: 'dispatch', intent, cacheParts: prepared.cacheParts } };
        }, context);
      } catch (error) {
        if (runtime.signal.aborted) throw error;
        const message = error instanceof Error ? error.message : 'workflow_prepare_failed';
        if (/^(workflow_binding_stale|workflow_connection_changed|working_set_stale):/.test(message)) {
          await update(runtime, task.input, 'pending', context, { error: message });
          await runtime.sleepUntil(runtime.now() + 250, { ...task.state.checkpoint, poll: (task.state.checkpoint.poll ?? 0) + 1 }, context);
          return;
        }
        await finish(runtime, task.input, { status: 'failed', error: { message } }, context);
      }
    },
    async dispatch(task, runtime, context) {
      const intent = task.state.checkpoint.intent!;
      await runtime.commit(async tx => {
        (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.frozen.runId]!.nodes[task.input.node.id]!.state = 'reconciling';
        return { status: 'running', checkpoint: { ...task.state.checkpoint, phase: 'reconcile' } };
      }, context);
      const existing = unwrap(await host.executions.byIdentity(task.input.frozen.identity, intent.identityKey));
      if (existing) return;
      try {
        await services.validate(task.input.frozen, task.input.node);
        const result = unwrap(await host.admission.admit({ ...task.input.frozen.identity, signal: runtime.signal }, intent));
        await runtime.commit(async tx => {
          (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.frozen.runId]!.nodes[task.input.node.id]!.executionId = result.executionId;
          return { status: 'running', checkpoint: { ...task.state.checkpoint, phase: 'reconcile', executionId: result.executionId } };
        }, context);
      } catch (error) { if (runtime.signal.aborted) throw error; await update(runtime, task.input, 'reconciling', context, { error: error instanceof Error ? error.message : 'workflow_admission_unknown' }); }
    },
    async reconcile(task, runtime, context) {
      services.bind(task.input.frozen.runId, String(runtime.taskId), task.input.node.id);
      const execution = unwrap(await host.executions.byIdentity(task.input.frozen.identity, task.state.checkpoint.intent!.identityKey));
      if (!execution) return finish(runtime, task.input, { status: 'failed', error: { message: 'workflow_execution_unallocated_recovery_required' } }, context);
      if (execution.commandDigest !== task.state.checkpoint.intent!.commandDigest) throw new Error('workflow_execution_identity_conflict');
      await update(runtime, task.input, 'reconciling', context, { executionId: execution.executionId });
      let receipt = execution.receipt;
      if (!receipt || receipt.outcome === 'unknown') {
        try {
          const reconciled = await host.executions.reconcile({ ...task.input.frozen.identity, signal: runtime.signal }, [execution.executionId]);
          if (reconciled.ok) receipt = reconciled.value[execution.executionId] ?? receipt;
          else if (['unauthorized', 'identity_conflict'].includes(reconciled.error.code)) return finish(runtime, task.input, { status: 'failed', error: { message: reconciled.error.message } }, context);
          if (!receipt || receipt.outcome === 'unknown') await host.executions.wait({ ...task.input.frozen.identity, signal: runtime.signal }, [execution.executionId]);
        } catch (error) { if (runtime.signal.aborted) throw error; }
        if (!receipt || receipt.outcome === 'unknown') {
          await runtime.sleepUntil(runtime.now() + 250, { ...task.state.checkpoint, poll: (task.state.checkpoint.poll ?? 0) + 1 }, context);
          return;
        }
      }
      if (receipt.outcome !== 'succeeded') return finish(runtime, task.input, { status: 'failed', error: { message: String(receipt.report.code || 'workflow_node_' + receipt.outcome) } }, context);
      try {
        const result = await services.finish(task.input.frozen, task.input.node, [execution.executionId], task.state.checkpoint.cacheParts!, runtime.signal);
        for (const artifact of result.artifacts) unwrap(await host.artifacts.authorize(task.input.frozen.identity, artifact));
        await finish(runtime, task.input, { status: 'completed', result: { ...result, receipt } }, context);
      } catch (error) { if (runtime.signal.aborted) throw error; await finish(runtime, task.input, { status: 'failed', error: { message: error instanceof Error ? error.message : 'workflow_output_invalid' } }, context); }
    },
    async adaptive(task, runtime, context) {
      const [outcome] = await runtime.outcomes([task.state.checkpoint.workerId as TaskId<{ outcomes: TaskOutcome<{ childId?: number; usage?: JsonObject }>[] }>], context);
      const executions = await workerExecutions(task.input, task.state.checkpoint.workerId!, runtime, context);
      await update(runtime, task.input, 'reconciling', context, { executionIds: executions.flatMap(effect => effect.executionId ? [effect.executionId] : []) });
      if (outcome?.status !== 'completed' || outcome.result.outcomes.some(value => value.status !== 'completed')) return finish(runtime, task.input, { status: 'failed', error: { message: 'workflow_adaptive_failed' } }, context);
      const usage: JsonObject = { models: {}, tools: {} };
      const add = (total: JsonObject, value: JsonObject) => { for (const [key, field] of Object.entries(value)) { if (typeof field === 'number') total[key] = Number(total[key] ?? 0) + field; else if (field && typeof field === 'object' && !Array.isArray(field)) { total[key] ??= {}; add(total[key] as JsonObject, field); } } };
      for (const worker of outcome.result.outcomes) if (worker.status === 'completed' && worker.result.usage) add(usage, worker.result.usage);
      await runtime.commit(async tx => {
        (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.frozen.runId]!.nodes[task.input.node.id]!.state = 'reconciling';
        return { status: 'running', checkpoint: { ...task.state.checkpoint, phase: 'adaptive_reconcile', executions, usage } };
      }, context);
    },
    async adaptive_reconcile(task, runtime, context) {
      services.bind(task.input.frozen.runId, String(runtime.taskId), task.input.node.id);
      const bound = { ...task.input.frozen.identity, signal: runtime.signal }, executions = structuredClone(task.state.checkpoint.executions!), ids: string[] = [];
      let pending = false;
      for (const effect of executions) {
        const found = await host.executions.byIdentity(bound, effect.identityKey);
        if (!found.ok) {
          if (['unauthorized', 'identity_conflict'].includes(found.error.code)) return finish(runtime, task.input, { status: 'failed', error: { message: found.error.message } }, context);
          pending = true; continue;
        }
        const execution = found.value;
        // An unallocated or unknown effect needs reconciliation, never another dispatch.
        if (!execution) { pending = true; continue; }
        if (execution.commandDigest !== effect.commandDigest || effect.executionId && effect.executionId !== execution.executionId || execution.targetRef !== task.input.node.target) {
          return finish(runtime, task.input, { status: 'failed', error: { message: 'workflow_execution_identity_conflict' } }, context);
        }
        effect.executionId = execution.executionId; ids.push(execution.executionId);
      }
      await runtime.commit(async tx => {
        Object.assign((await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.frozen.runId]!.nodes[task.input.node.id]!, { state: 'reconciling', executionIds: ids });
        return { status: 'running', checkpoint: { ...task.state.checkpoint, executions } };
      }, context);
      for (const id of ids) {
        const found = await host.executions.get(bound, id);
        if (!found.ok) {
          if (['unauthorized', 'identity_conflict'].includes(found.error.code)) return finish(runtime, task.input, { status: 'failed', error: { message: found.error.message } }, context);
          pending = true; continue;
        }
        let receipt = found.value.receipt;
        if (!receipt || receipt.outcome === 'unknown') {
          try {
            const reconciled = await host.executions.reconcile(bound, [id]);
            if (reconciled.ok) receipt = reconciled.value[id] ?? receipt;
            else if (['unauthorized', 'identity_conflict'].includes(reconciled.error.code)) return finish(runtime, task.input, { status: 'failed', error: { message: reconciled.error.message } }, context);
            if (!receipt || receipt.outcome === 'unknown') await host.executions.wait(bound, [id]);
          } catch (error) { if (runtime.signal.aborted) throw error; }
          if (!receipt || receipt.outcome === 'unknown') pending = true;
        }
      }
      if (pending) {
        await runtime.sleepUntil(runtime.now() + 250, { ...task.state.checkpoint, executions, poll: (task.state.checkpoint.poll ?? 0) + 1 }, context);
        return;
      }
      try {
        const result = await services.finish(task.input.frozen, task.input.node, ids, {}, runtime.signal);
        for (const artifact of result.artifacts) unwrap(await host.artifacts.authorize(task.input.frozen.identity, artifact));
        await finish(runtime, task.input, { status: 'completed', result: { ...result, usage: task.state.checkpoint.usage! } }, context);
      } catch (error) { if (runtime.signal.aborted) throw error; await finish(runtime, task.input, { status: 'failed', error: { message: error instanceof Error ? error.message : 'workflow_adaptive_evidence_invalid' } }, context); }
    },
  }, async abort(task, runtime, context) {
    if (task.state.checkpoint.workerId) {
      const effects = task.state.checkpoint.executions ?? await workerExecutions(task.input, task.state.checkpoint.workerId, runtime, context), ids: string[] = [];
      for (const effect of effects) {
        const execution = unwrap(await host.executions.byIdentity(task.input.frozen.identity, effect.identityKey));
        if (execution && execution.commandDigest === effect.commandDigest) ids.push(execution.executionId);
      }
      for (const id of ids) await host.executions.cancel(task.input.frozen.identity, [id]);
      await update(runtime, task.input, 'aborted', context, { executionIds: ids });
    }
    const intent = task.state.checkpoint.intent;
    const execution = intent && unwrap(await host.executions.byIdentity(task.input.frozen.identity, intent.identityKey));
    if (execution) {
      await host.executions.cancel(task.input.frozen.identity, [execution.executionId]);
      await update(runtime, task.input, 'aborted', context, { executionId: execution.executionId });
    }
    await finish(runtime, task.input, { status: 'aborted', reason: 'workflow_supervisor_stopped' }, context);
  } });
  const supervisor = defineTask<FrozenWorkflow, { phase: 'create'; ids: number[] } | { phase: 'join'; ids: number[] }, { outcomes: TaskOutcome<WorkflowNodeResult>[] }>({ name: 'aimo.workflow_supervisor', version: 1, initial: () => ({ phase: 'create', ids: [] }), phases: {
    async create(task, runtime, context) {
      services.bind(task.input.runId, String(runtime.taskId));
      const nodes = scheduleGraph(task.input);
      await runtime.commit(async tx => {
        const run = (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.runId]!, ids: number[] = [], byId = new Map<string, number>(), writers = new Map<string, number>();
        for (const value of nodes) {
          const predecessor = value.effects === 'writes_host' ? writers.get(value.target) : undefined;
          const id = Number(await tx.createTask(node, { frozen: task.input, node: value, dependencies: value.dependencies.map(id => byId.get(id)!), ...(predecessor ? { predecessor } : {}), parentId: Number(runtime.conversationId) }, { ownership: { kind: 'task', taskId: runtime.taskId } }));
          run.nodes[value.id] = { taskId: id, dependencies: value.dependencies, state: 'pending' };
          byId.set(value.id, id); ids.push(id);
          if (value.effects === 'writes_host') writers.set(value.target, id);
        }
        return { status: 'waiting', checkpoint: { phase: 'join', ids }, on: ids as TaskId[], policy: 'allSettled' };
      }, context);
    },
    async join(task, runtime, context) {
      const outcomes = await runtime.outcomes(task.state.checkpoint.ids as TaskId<WorkflowNodeResult>[], context);
      await runtime.commit(async tx => {
        const run = (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.runId]!;
        for (const [index, outcome] of outcomes.entries()) {
          const value = Object.values(run.nodes).find(node => node.taskId === task.state.checkpoint.ids[index]);
          if (value && outcome.status !== 'completed') Object.assign(value, { state: outcome.status === 'aborted' ? 'aborted' : 'failed', error: 'error' in outcome ? outcome.error?.message ?? 'workflow_node_stopped' : 'workflow_node_stopped' });
        }
        run.state = outcomes.every(value => value.status === 'completed') ? 'completed' : 'failed';
        return { status: 'terminal', outcome: outcomes.every(value => value.status === 'completed') ? { status: 'completed', result: { outcomes } } : { status: 'failed', error: { message: 'workflow_nodes_failed' }, result: { outcomes } } };
      }, context);
      services.project((await runtime.snapshot(WorkflowRunsDoc, runtime.conversationId, context))!.runs[task.input.runId]!);
    },
  }, async abort(task, runtime, context) {
    await runtime.commit(async tx => { (await tx.doc(WorkflowRunsDoc, runtime.conversationId)).runs[task.input.runId]!.state = 'aborted'; return { status: 'terminal', outcome: { status: 'aborted', reason: 'workflow_stopped' } }; }, context);
    services.project((await runtime.snapshot(WorkflowRunsDoc, runtime.conversationId, context))!.runs[task.input.runId]!);
  } });
  return { node, supervisor };
}
import { defineDoc } from '@earendil-works/pi-durable';
const StatusDoc = defineDoc<{ stopRevision: number }>({ checkpointWhen: () => false, kind: 'aimo.status', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ stopRevision: 0 }) });
const IntentsDoc = defineDoc<{ intents: Record<string, { taskId: string; commandDigest: string }> }>({ checkpointWhen: () => false, kind: 'aimo.execution_intents', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ intents: {} }) });
