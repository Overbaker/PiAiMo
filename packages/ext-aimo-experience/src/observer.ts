// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostApi } from '@aimo/host-api';
import { defineTask, type Harness, type ConversationId, type JsonObject } from '@earendil-works/pi-durable';
import { bind } from './identity.js';
import { ExperienceState, ModelRoles, AgentProfile } from './documents.js';

type Input = { runId: string };
type State = { phase: 'recall' | 'wait' | 'capture' };
export type CaptureModel = { role: string; provider: string; id: string; configRevision: string };
export function createObserver(host: HostApi, configuredModel?: CaptureModel) {
  return defineTask<Input, State, void>({
    name: 'aimo.experience.observe', version: 1, initial: () => ({ phase: 'recall' }),
    phases: {
      async recall(task, api, context) {
        const bound = await bind(api, context);
        if (!bound.ok || !host.experience) throw new Error('Experience observer requires an authorized host.');
        const run = await host.experience.run(bound.value, undefined, task.input.runId);
        if (!run.ok) throw new Error(run.error.message);
        const recall = await host.experience.recall(bound.value, run.value.runId, run.value.intent);
        if (!recall.ok) throw new Error(recall.error.message);
        await api.commit(async tx => {
          const doc = await tx.doc(ExperienceState, api.conversationId);
          doc.runs[task.input.runId] ??= { taskId: api.taskId };
          const state = doc.runs[task.input.runId]!;
          state.recall = JSON.parse(JSON.stringify(recall.value?.evidence ?? {})) as JsonObject;
          return { status: 'running', checkpoint: { phase: 'wait' } };
        }, context);
      },
      async wait(task, api, context) {
        const bound = await bind(api, context);
        if (!bound.ok || !host.experience) throw new Error('Experience observer requires an authorized host.');
        while (true) {
          const run = await host.experience.run(bound.value, undefined, task.input.runId);
          if (!run.ok) throw new Error(run.error.message);
          if (run.value.phase === 'terminal') break;
          return api.sleepUntil(api.now() + 1000, task.state.checkpoint, context);
        }
        await api.commit(() => ({ status: 'running', checkpoint: { phase: 'capture' } }), context);
      },
      async capture(task, api, context) {
        const bound = await bind(api, context);
        if (!bound.ok || !host.experience) throw new Error('Experience observer requires an authorized host.');
        const roles = await api.snapshot(ModelRoles, api.conversationId, context);
        const role = configuredModel ?? roles?.roles.workerDeepSeekFlash ?? roles?.roles.workerFast;
        const resolution = await api.memo('capture-model', role ?? null, context);
        await api.commit(async tx => {
          const doc = await tx.doc(ExperienceState, api.conversationId);
          doc.runs[task.input.runId] = { ...doc.runs[task.input.runId], model: resolution };
        }, context);
        const capture = () => host.experience!.capture(bound.value, task.input.runId, async (prompt, signal) => {
          if (!resolution) return { unavailable: 'gate_unavailable' };
          const model = api.models.getModel(resolution.provider, resolution.id);
          if (!model || !await api.models.checkAuth(resolution.provider, { signal })) return { unavailable: 'gate_unavailable' };
          const answer = await api.models.completeSimple(model, { systemPrompt: prompt.system,
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }], timestamp: api.now() }] },
            { signal, maxTokens: 1200 });
          if (answer.stopReason === 'error' || answer.stopReason === 'aborted') return { unavailable: 'gate_failed' };
          return { text: answer.content.filter(part => part.type === 'text').map(part => part.text).join('\n'), model: resolution.provider + '/' + resolution.id };
        });
        let receipt = await capture();
        while (receipt.ok && (receipt.value.state === 'pending' || receipt.value.state === 'fallback'
          && (['timeout', 'gate_failed', 'aborted'].includes(receipt.value.reason) || receipt.value.reason.startsWith('fallback:capture_failed'))
          && (receipt.value.attempts ?? 1) < 2)) {
          return api.sleepUntil(api.now() + 1000, task.state.checkpoint, context);
        }
        if (!receipt.ok) throw new Error(receipt.error.message);
        await api.commit(async tx => {
          const doc = await tx.doc(ExperienceState, api.conversationId);
          doc.runs[task.input.runId] ??= { taskId: api.taskId };
          const state = doc.runs[task.input.runId]!;
          state.capture = JSON.parse(JSON.stringify(receipt.value)) as JsonObject;
          return { status: 'terminal', outcome: { status: 'completed', result: undefined } };
        }, context);
      },
    },
    async abort(_task, api, context) { await api.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context); },
  });
}

export async function startExperienceRun(host: HostApi, harness: Harness, id: ConversationId, runId: string, context: Parameters<Harness['commit']>[1]) {
  const task = createObserver(host);
  const taskId = await harness.commit(async tx => {
    const agent = await tx.doc(AgentProfile, id);
    if (!Array.isArray(agent.extensions) || !agent.extensions.includes('aimo-experience')) return;
    const doc = await tx.doc(ExperienceState, id);
    if (doc.runs[runId]?.taskId !== undefined) return doc.runs[runId]!.taskId;
    const taskId = await tx.createTask(task, { runId }, { conversationId: id, ownership: { kind: 'conversation' }, background: true });
    doc.runs[runId] = { taskId };
    return taskId;
  }, context);
  if (taskId !== undefined) harness.resume();
  return taskId;
}
