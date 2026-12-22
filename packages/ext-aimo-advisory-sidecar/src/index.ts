// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ArtifactRefSchema, Type, canonicalJson, type HostApi } from '@aimo/host-api';
import { defineExtension, defineTool, section, type JsonObject } from '@earendil-works/pi-durable';
import { AdvisoryDoc, AdvisoryRolesDoc, ReviewObligationsDoc, ReviewPlanDoc, evidenceId, type AdvisoryItem, type RoleResolution, type AdvisoryOptions } from './documents.js';
import { advisoryContext, evidenceCurrent } from './evidence.js';
import { completionGate } from './gate.js';
import { createReviewTask } from './review-task.js';

export const manifest = { name: 'advisory-sidecar', version: '0.1.0', order: 40, dependsOn: ['aimo-core'] } as const;
export const documents = [AdvisoryDoc, ReviewObligationsDoc, ReviewPlanDoc];
const id = Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$' });
const settings = { threshold: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })), timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 60_000 })) };
const parameters = Type.Union([
  Type.Object({ action: Type.Literal('read') }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('plan'), expectedRevision: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('decision'), gate: id, state: Type.Record(Type.String(), Type.Unknown()),
    options: Type.Array(id, { minItems: 2, maxItems: 16 }), fallback: id, ...settings }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('review'), obligationId: id, producingExecution: id, targetRef: id,
    evidence: Type.Array(ArtifactRefSchema, { minItems: 1, maxItems: 4 }), criteria: Type.Array(Type.String({ minLength: 1, maxLength: 2000 }), { minItems: 1, maxItems: 16 }),
    required: Type.Optional(Type.Boolean()), ...settings }, { additionalProperties: false }),
]);
/** Image review by the fast model takes seconds, not the 1.5 s an enumerated text decision needs; it runs in the background either way. */
export const VISUAL_REVIEW_TIMEOUT_MS = 30_000;
const text = (value: unknown) => ({ output: [{ type: 'text' as const, text: canonicalJson(value) }] });

export function createExtension(host: HostApi, options: AdvisoryOptions = {}) {
  const task = createReviewTask(host);
  const tool = defineTool({ name: 'aimo_review', description: 'Queue enumerated advice or visual review in the background; read its trace and required obligations. Advance the plan revision when replanning. Advice grants no authority.',
    parameters, replay: 'safe', executionMode: 'sequential',
    async execute(args, api, context) {
      // A conversation that never planned or reviewed has no documents yet; read them as null, not undefined.
      if (args.action === 'read') return text({ plan: await api.snapshot(ReviewPlanDoc, api.conversationId, context) ?? null,
        obligations: await api.snapshot(ReviewObligationsDoc, api.conversationId, context) ?? null, advice: await api.snapshot(AdvisoryDoc, api.conversationId, context) ?? null });
      if (args.action === 'plan') return text(await api.commit(async tx => {
        const plan = await tx.doc(ReviewPlanDoc, api.conversationId);
        const items = await tx.doc(AdvisoryDoc, api.conversationId);
        const key = `plan:${api.callId}`;
        if (Object.hasOwn(items.items, key)) return { revision: items.items[key]!.basis.planRevision };
        if (Object.keys(items.items).length >= 512) throw new Error('Advisory item limit reached.');
        if (plan.revision !== args.expectedRevision) throw new Error('Advisory plan revision changed; read the current revision.');
        plan.revision++;
        items.items[key] = { requestId: key, gate: 'plan', role: 'classifier', model: null, basis: { evidenceIds: [], planRevision: plan.revision,
          targetRef: '', targetIncarnation: '', producingExecution: '' }, state: {}, options: [], fallback: '', threshold: 0.85, timeoutMs: 1500,
          evidence: [], criteria: [], required: false, obligationId: null, status: 'done', taskId: null, trace: null };
        return { revision: plan.revision };
      }, context));
      if (canonicalJson(args).length > 16_384) throw new Error('Advisory input exceeds 16384 characters.');
      const visual = args.action === 'review';
      if (!visual && (new Set(args.options).size !== args.options.length || !args.options.includes(args.fallback))) throw new Error('Decision options must be unique and include the fallback.');
      const bound = await advisoryContext(api, context);
      const execution = visual ? await host.executions.get(bound, args.producingExecution) : undefined;
      if (visual && (!execution?.ok || execution.value.targetRef !== args.targetRef)) throw new Error('Review evidence must belong to an authorized producing execution and target.');
      const requestId = `request:${api.callId}`;
      const roles = (await api.snapshot(AdvisoryRolesDoc, api.conversationId, context))?.roles ?? {};
      const role = visual ? 'visualReview' : 'classifier';
      const resolved = roles[role];
      const model: RoleResolution | null = resolved?.role === role && resolved.provider && resolved.id && resolved.configRevision
        ? { role, provider: resolved.provider, id: resolved.id, configRevision: resolved.configRevision } : null;
      const hint = options.modelRoles?.[role];
      if (model && hint && hint.provider === model.provider && hint.id === model.id && hint.configRevision === model.configRevision) {
        if (hint.model) model.modelId = hint.model.modelId;
        if (hint.type) model.type = hint.type;
        if (hint.thinkingLevel !== undefined) model.thinkingLevel = hint.thinkingLevel;
        if (hint.contextWindow !== undefined) model.contextWindow = hint.contextWindow;
      }
      const basis = { evidenceIds: visual ? args.evidence.map(evidenceId) : [], planRevision: (await api.snapshot(ReviewPlanDoc, api.conversationId, context))?.revision ?? 0,
        targetRef: visual ? args.targetRef : '', targetIncarnation: execution?.ok ? execution.value.incarnation : '', producingExecution: visual ? args.producingExecution : '' };
      const item: AdvisoryItem = { requestId, gate: visual ? 'visual_review' : args.gate, role, model, basis,
        state: visual ? { evidenceIds: basis.evidenceIds, producingExecution: basis.producingExecution, targetRef: basis.targetRef } : args.state as JsonObject,
        options: visual ? ['pass', 'fail', 'unknown'] : args.options, fallback: visual ? 'unknown' : args.fallback,
        threshold: visual ? Math.max(0.85, args.threshold ?? 0.85) : args.threshold ?? 0.85, timeoutMs: args.timeoutMs ?? (visual ? VISUAL_REVIEW_TIMEOUT_MS : 1500),
        evidence: visual ? args.evidence : [], criteria: visual ? args.criteria : [], required: visual && (args.required ?? true),
        obligationId: visual ? args.obligationId : null, status: 'pending', taskId: null, trace: null };
      if (visual && !await evidenceCurrent(host, bound, item)) throw new Error('Review requires current receipt-backed authorized evidence.');
      return text(await api.commit(async tx => {
        const document = await tx.doc(AdvisoryDoc, api.conversationId);
        if (Object.hasOwn(document.items, requestId)) return { requestId, taskId: document.items[requestId]!.taskId, status: document.items[requestId]!.status };
        if (Object.keys(document.items).length >= 512) throw new Error('Advisory item limit reached.');
        const plan = await tx.doc(ReviewPlanDoc, api.conversationId);
        if (plan.revision !== basis.planRevision) throw new Error('Plan changed during review preparation; retry with the current plan.');
        const taskId = await tx.createTask(task, { requestId }, { ownership: { kind: 'conversation' }, conversationId: api.conversationId, background: true });
        document.items[requestId] = { ...item, taskId };
        if (item.obligationId) {
          const obligations = await tx.doc(ReviewObligationsDoc, api.conversationId);
          const previous = obligations.obligations[item.obligationId];
          obligations.obligations[item.obligationId] = { obligationId: item.obligationId, required: item.required || previous?.required === true,
            basis, evidence: item.evidence, criteria: item.criteria, requestId, status: 'pending', verdict: null, waiver: null };
        }
        return { requestId, taskId, status: 'pending' };
      }, context));
    },
  });
  return defineExtension({ name: manifest.name, tools: [tool], tasks: [task], wraps: [completionGate(host)],
    sections: [section('aimo_advisory', () => 'advisory-sidecar: use aimo_review to queue enumerated advice and visual obligations over committed execution artifacts. Reviews never grant authority. Use action plan with expectedRevision when replanning. Completion requires current pass verdicts for required obligations, or aimo_complete({summary, deliverables, waive: [{obligationId, reason}]}). Codemode completion uses the same gate. Missing or pending reviews are unknown; continue preparation and host work while reviews run.')] });
}

export * from './documents.js';
export * from './decisions.js';
export * from './gate.js';
export * from './evidence.js';
export * from './review-task.js';
export * from './user-actions.js';
