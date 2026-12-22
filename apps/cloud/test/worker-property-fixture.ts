// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Shared fixture for the worker property tests (harness-properties, decision-gate-properties): a seeded generator
 * and the real `CloudSubagents` bridge + orchestrator with a scripted runner in place of Pi. No model is called.
 */
import { OrchestrationError, modelKey, terminal, workerStopReason } from '@aimo/agent-orchestrator';
import type { ModelRef, OrchestratorLimits, RunnerEvent, TaskRecord, WorkerModelPolicy, WorkerOutput } from '@aimo/agent-orchestrator';
import type { ModelRuntime, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { WorkerRunConfig } from '@aimo/contracts';
import type { Artifacts } from '../src/artifacts.js';
import type { DecisionPort } from '../src/subagents/decision-gates.js';
import { CloudSubagents } from '../src/subagents/bridge.js';
import { runWorkerTasks } from '../src/subagents/policy-projection.js';
import type { RunRecord } from '../src/records.js';
import { Store, id, now } from '../src/store.js';

/**
 * Park–Miller minimal standard generator: small, seedable and identical on every platform. The first draws of a
 * small seed are tiny (seed × 16807 / 2³¹), so a few are discarded before use.
 */
export function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  for (let index = 0; index < 4; index++) next();
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!, chance: (p: number) => next() < p,
    shuffle: <T>(values: readonly T[]): T[] => { const out = [...values]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; } };
}
export type Rng = ReturnType<typeof random>;
export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export const eventually = async (check: () => boolean, message: string, ms = 10_000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() >= end) throw new Error(message); await sleep(5); } };
export function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
export const waitAbort = (signal: AbortSignal) => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });

export type Script = (task: TaskRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void) => Promise<WorkerOutput>;
export const bridgeLimits: Partial<OrchestratorLimits> = { concurrent: 256, perRun: 256, perPrincipal: 256, perProvider: 256, queued: 1024, perRunQueued: 512, taskTimeoutMs: 400 };
const noArtifacts = { get: () => { throw new Error('artifact_not_found'); } } as unknown as Artifacts;

export function runRecord(runId: string, workerConfig?: WorkerRunConfig): RunRecord {
  return { projectId: 'worker-project', principalId: 'worker-owner', bundle: { manifest: { contentHash: 'bundle', skills: [] }, contents: {} }, modelState: 'running', metrics: {}, run: {
    runId, conversationId: 'conversation-' + runId, phase: 'running', outcome: null, acceptedAt: now(), revision: 0, eventCursor: 0,
    frozenInput: { clientRequestId: id(), intent: 'Worker property fixture.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], ...(workerConfig ? { workerConfig } : {}) },
    frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] },
  } } as unknown as RunRecord;
}

/** A model runtime whose catalog is the mutable `catalog` set of model keys (a model can be withdrawn mid-run). */
export const fakeRuntime = (catalog: Set<string>) => ({ refresh: async () => {}, getModel: (provider: string, modelId: string) => catalog.has(provider + '/' + modelId) ? { input: ['text'] } : undefined, hasConfiguredAuth: () => true }) as unknown as ModelRuntime;

export class Bridge {
  readonly workers: CloudSubagents;
  delegateTool!: ToolDefinition;
  constructor(readonly store: Store, readonly runId: string, decide: DecisionPort | undefined, script: Script, readonly policy: WorkerModelPolicy, readonly catalog: Set<string>, limits: Partial<OrchestratorLimits> = bridgeLimits) {
    this.workers = new CloudSubagents({ store, artifacts: noArtifacts, candidates: noArtifacts, configuration: { policy, limits }, authorize: () => {}, publish: () => {}, ...(decide ? { decide } : {}) });
    (this.workers as unknown as { runner: unknown }).runner = {
      validateModel: (ref: ModelRef) => { if (!catalog.has(modelKey(ref))) throw new OrchestrationError('worker_model_unavailable'); },
      run: (task: TaskRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void) => script(task, signal, emit),
    };
  }
  async open(): Promise<this> { this.delegateTool = (await this.workers.tools(this.runId, fakeRuntime(this.catalog))).find(tool => tool.name === 'aimo_delegate')!; return this; }
  async delegate(callId: string, tasks: Record<string, unknown>[]): Promise<{ taskIds: string[]; error?: string; text: string }> {
    const result = await this.delegateTool.execute(callId, { tasks } as never, undefined, undefined, undefined as never) as { content: { text: string }[]; details: { aimoErrorCode?: string } };
    const text = result.content[0]!.text;
    if (result.details.aimoErrorCode) return { taskIds: [], error: result.details.aimoErrorCode, text };
    return { taskIds: (JSON.parse(text) as { tasks: { taskId: string }[] }).tasks.map(task => task.taskId), text };
  }
  tasks(): TaskRecord[] { return runWorkerTasks(this.store, this.runId); }
  settled(): boolean {
    const tasks = this.tasks();
    return tasks.every(task => terminal(task.state)) && tasks.filter(task => workerStopReason(task)).every(task => this.store.get('worker_stop_action', this.runId + ':' + task.id));
  }
  close(): void { this.workers.manager.shutdown(); }
}
