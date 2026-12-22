// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolveWorkerModel } from '@aimo/agent-orchestrator';
import { readFileSync } from 'node:fs';
import { BACKGROUND_CONTEXT, defineExtension, defineTask, type Harness } from '@aimo/durable-host';
import { canonicalJson, ifcBuildingElements } from '@aimo/contracts';
import type { DurableModels } from '@aimo/durable-host';
import type { AiMoSessionService } from '../sessions.js';
import { now } from '../store.js';
import { IFC_SYSTEM_PROMPT, parseSuggestions, type SuggestAnswer } from './suggest-gate.js';
import { ifcSuggestions, type SemanticJob } from './suggestions.js';

/** A durable, metadata-only worker; its optional image is read from the same authorized capture. */
export function semanticJobs(service: AiMoSessionService, models: DurableModels) {
  let active = 0;
  const task = defineTask<{ key: string }, { phase: 'generate' } | { phase: 'publish'; answer: SuggestAnswer }, null>({
    name: 'aimo.ifc-semantic', version: 1, initial: () => ({ phase: 'generate' }),
    phases: {
      async generate(task, runtime, context) {
        const job = service.store.require<SemanticJob>('ifc_semantic_job', task.input.key);
        if (active >= 2) return runtime.sleepUntil(runtime.now() + 1000, task.state.checkpoint, context);
        active++;
        const started = Date.now();
        try {
          const actor = { kind: 'user' as const, principalId: job.principalId, sessionId: '', csrfToken: '' };
          service.project(actor, job.projectId); service.auth.useDevice(job.principalId, job.record.document.deviceId, job.projectId);
          const policy = service.options.workers?.policy, preset = policy?.presets?.semantic;
          const selected = policy && preset ? resolveWorkerModel({ ...policy, lockedModel: undefined }, preset.model).model : { provider: 'openai-codex', id: 'gpt-6-sol' };
          const model = models.models.getModel(selected.provider, selected.id);
          if (!model || !await models.models.checkAuth(selected.provider, { signal: runtime.signal })) throw new Error('semantic_unavailable');
          const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [{ type: 'text', text: canonicalJson(job.input) }];
          if (job.record.imageRef) {
            const image = service.artifacts.authorize(actor, job.record.imageRef);
            if (image.projectId !== job.projectId || image.mediaType !== 'image/png' || image.size > 8 * 1024 * 1024) throw new Error('semantic_image_invalid');
            content.push({ type: 'text', text: canonicalJson({ screenBoxes: job.record.selection.objects.filter(object => job.input.objects.some(input => input.objectId === object.id)).map((object, index) => ({ number: index + 1, objectId: object.id, screenBox: object.screenBox ?? null })) }) });
            content.push({ type: 'image', data: readFileSync(service.artifacts.path(job.record.imageRef)).toString('base64'), mimeType: image.mediaType });
          }
          const answer = await models.models.completeSimple(model, { systemPrompt: IFC_SYSTEM_PROMPT + '\nCatalog: ' + canonicalJson(ifcBuildingElements), messages: [{ role: 'user', content, timestamp: Date.now() }] }, { signal: runtime.signal, reasoning: preset?.thinkingLevel === 'off' ? undefined : preset?.thinkingLevel ?? 'medium', maxTokens: 16384 });
          if (answer.stopReason === 'error' || answer.stopReason === 'aborted') throw new Error('semantic_failed');
          const result = { text: answer.content.filter(part => part.type === 'text').map(part => part.type === 'text' ? part.text : '').join('\n'), model: selected.provider + '/' + selected.id, tokens: answer.usage };
          service.store.put('ifc_semantic_usage', job.key, { projectId: job.projectId, preset: 'semantic', model: result.model, tokens: result.tokens, latencyMs: Date.now() - started, at: now() });
          await runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'publish', answer: result } }), context);
        } catch (error) {
          if (runtime.signal.aborted) throw error;
          ifcSuggestions(service).failed(job.key, error instanceof Error ? error.message : 'semantic_failed');
          await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: 'semantic_failed' } } }), context);
        } finally { active--; }
      },
      async publish(task, runtime, context) {
        const job = service.store.require<SemanticJob>('ifc_semantic_job', task.input.key);
        await ifcSuggestions(service).complete(job.key, parseSuggestions(task.state.checkpoint.answer.text, job.input, 'sol').filter(object => object.confidence >= 0.7));
        await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context);
      },
    },
    async abort(task, runtime, context) {
      ifcSuggestions(service).failed(task.input.key, 'semantic_cancelled');
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context);
    },
  });
  return {
    extension: defineExtension({ name: 'aimo-ifc-semantic', tasks: [task] }),
    schedule: (harness: Harness) => async (job: SemanticJob): Promise<void> => {
      await harness.commit(async tx => {
        const conversation = await tx.createConversation({ ownership: { kind: 'ownerless' } });
        await tx.createTask(task, { key: job.key }, { conversationId: conversation.id, ownership: { kind: 'conversation' }, background: true });
      }, BACKGROUND_CONTEXT);
    },
  };
}
