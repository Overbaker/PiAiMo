// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoCompleteInputSchema, Type, type HostApi } from '@aimo/host-api';
import { defineTool, wrapTool, type ToolExecutionApi, type ToolRegistration, type Tx, type ConversationId } from '@earendil-works/pi-durable';
import { AdvisoryDoc, ReviewObligationsDoc, ReviewPlanDoc, type ReviewObligation, type AdvisoryItem } from './documents.js';
import { advisoryContext, evidenceCurrent, sameBasis } from './evidence.js';

export const WaiverSchema = Type.Object({ obligationId: Type.String({ minLength: 1, maxLength: 128 }), reason: Type.String({ minLength: 1, maxLength: 2000 }) }, { additionalProperties: false });
export type WaiverInput = { obligationId: string; reason: string };
export function verdictPasses(obligation: ReviewObligation, planRevision: number, threshold = 0.85): boolean {
  if (obligation.basis.planRevision !== planRevision) return false;
  if (obligation.waiver && obligation.waiver.reason.trim() && sameBasis(obligation.waiver.basis, obligation.basis)) return true;
  const verdict = obligation.verdict;
  return obligation.status === 'done' && !!verdict && verdict.requestId === obligation.requestId && sameBasis(verdict.basis, obligation.basis)
    && verdict.option === 'pass' && typeof verdict.confidence === 'number' && Number.isFinite(verdict.confidence)
    && verdict.confidence >= threshold && verdict.confidence <= 1;
}
export function reviewSatisfied(obligation: ReviewObligation, planRevision: number, item?: AdvisoryItem): boolean {
  if (obligation.waiver && verdictPasses(obligation, planRevision)) return true;
  return !!item && !!item.model && item.role === 'visualReview' && item.model.role === 'visualReview' && item.status === 'done'
    && Number.isFinite(item.threshold) && item.threshold >= 0.85 && item.threshold <= 1
    && verdictPasses(obligation, planRevision, item.threshold) && sameBasis(item.basis, obligation.basis)
    && item.requestId === obligation.requestId && !!item.trace && !item.trace.fallback && item.trace.option === 'pass'
    && item.trace.confidence === obligation.verdict?.confidence;
}
export async function recordWaivers(tx: Tx, conversationId: ConversationId, waivers: readonly WaiverInput[], actor: string): Promise<void> {
  const document = await tx.doc(ReviewObligationsDoc, conversationId);
  const revision = (await tx.doc(ReviewPlanDoc, conversationId)).revision;
  if (waivers.length > 64 || !actor.trim() || new Set(waivers.map(waiver => waiver.obligationId)).size !== waivers.length) throw new Error('Invalid review waivers.');
  for (const waiver of waivers) {
    if (typeof waiver.reason !== 'string' || !waiver.reason.trim() || waiver.reason.length > 2000) throw new Error('Each review waiver requires a nonempty reason (at most 2000 characters).');
    if (!Object.hasOwn(document.obligations, waiver.obligationId)) throw new Error(`Unknown review obligation: ${waiver.obligationId}`);
  }
  for (const waiver of waivers) {
    const obligation = document.obligations[waiver.obligationId]!;
    obligation.basis.planRevision = revision;
    obligation.waiver = { reason: waiver.reason.trim(), actor, at: new Date().toISOString(), basis: JSON.parse(JSON.stringify(obligation.basis)) };
  }
}
function refusal(ids: string[]) {
  return { isError: true, output: [{ type: 'text' as const, text: `Review required: ${ids.join(', ')}. Request a fresh aimo_review verdict for the current evidence and plan, or call aimo_complete with waive: [{ obligationId, reason }]. Missing, pending, stale, malformed and timed-out reviews are unknown.` }],
    details: { code: 'review_required', obligationIds: ids } };
}
export function completionGate(host: HostApi) {
  const target = defineTool({ name: 'aimo_complete', description: 'Complete delivery.', parameters: AimoCompleteInputSchema,
    async execute() { throw new Error('Completion gate requires the core completion tool.'); } });
  return wrapTool(target as ToolRegistration, native => ({
    ...native,
    // Keep the installed core contract, including optional declarations and hidden
    // TypeBox metadata. Rebuilding an Object would recompute its required fields.
    parameters: Object.create(Object.getPrototypeOf(native.parameters), {
      ...Object.getOwnPropertyDescriptors(native.parameters),
      properties: {
        ...Object.getOwnPropertyDescriptor(native.parameters, 'properties'),
        value: { ...(native.parameters as typeof AimoCompleteInputSchema).properties, waive: Type.Optional(Type.Array(WaiverSchema, { maxItems: 64 })) },
      },
    }),
    description: `${native.description} Required advisory reviews must pass for current evidence, plan, target and execution, or be waived with a reason.`,
    async execute(raw, api, context) {
      const { waive, ...args } = raw as { waive?: WaiverInput[]; [key: string]: unknown };
      const bound = await advisoryContext(api, context);
      if (waive?.length) await api.commit(tx => recordWaivers(tx, api.conversationId, waive, `parent:${bound.principalId}:${api.callId}`), context);
      const obligations = (await api.snapshot(ReviewObligationsDoc, api.conversationId, context))?.obligations ?? {};
      const revision = (await api.snapshot(ReviewPlanDoc, api.conversationId, context))?.revision ?? 0;
      const valid = new Set<string>();
      const requests = (await api.snapshot(AdvisoryDoc, api.conversationId, context))?.items ?? {};
      for (const obligation of Object.values(obligations).filter(value => value.required)) {
        const request = requests[obligation.requestId];
        const waived = !!obligation.waiver && verdictPasses(obligation, revision);
        if (waived || reviewSatisfied(obligation, revision, request) && await evidenceCurrent(host, bound, obligation)) valid.add(obligation.obligationId);
      }
      const missing = Object.values(obligations).filter(value => value.required && !valid.has(value.obligationId)).map(value => value.obligationId);
      if (missing.length) return refusal(missing);
      const fenced: ToolExecutionApi = { ...api, commit: (change, commitContext) => api.commit(async tx => {
        const current = (await tx.doc(ReviewObligationsDoc, api.conversationId)).obligations;
        const plan = (await tx.doc(ReviewPlanDoc, api.conversationId)).revision;
        const advice = (await tx.doc(AdvisoryDoc, api.conversationId)).items;
        for (const obligation of Object.values(current)) {
          if (obligation.required && (!valid.has(obligation.obligationId) || !reviewSatisfied(obligation, plan, advice[obligation.requestId])
            || !sameBasis(obligation.basis, obligations[obligation.obligationId]!.basis) || obligation.requestId !== obligations[obligation.obligationId]!.requestId)) {
            throw new Error(`Review changed during completion: ${obligation.obligationId}. Retry completion with a fresh verdict or waiver.`);
          }
        }
        return change(tx);
      }, commitContext) };
      return native.execute(args, fenced, context);
    },
  }));
}
