// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostApi } from '@aimo/host-api';
import type { Harness, ConversationId, ToolExecutionApi } from '@earendil-works/pi-durable';
import { AdvisoryDoc, AdvisoryIdentityDoc, ReviewObligationsDoc, ReviewPlanDoc } from './documents.js';
import { recordWaivers, verdictPasses, reviewSatisfied, type WaiverInput } from './gate.js';

import { evidenceCurrent } from './evidence.js';

export type ReviewSummary = { planRevision: number; obligations: { obligationId: string; required: boolean; state: 'pass' | 'fail' | 'unknown' | 'pending' | 'waived'; reason: string | null }[] };
type Context = Parameters<ToolExecutionApi['commit']>[1];
export async function reviewUserAction(harness: Harness, conversationId: ConversationId, context: Context,
  action: { kind: 'read' } | { kind: 'waive'; waivers: readonly WaiverInput[]; actor: string }, host?: HostApi): Promise<ReviewSummary> {
  const conversation = await harness.conversation(conversationId, context);
  if (!conversation || !(await conversation.agent(context)).extensions.some(extension => extension.name === 'advisory-sidecar')) throw new Error('advisory-sidecar is not selected in this conversation.');
  if (action.kind === 'waive') await harness.commit(tx => recordWaivers(tx, conversationId, action.waivers, action.actor), context);
  const plan = (await harness.snapshot(ReviewPlanDoc, conversationId, context))?.revision ?? 0;
  const document = await harness.snapshot(ReviewObligationsDoc, conversationId, context);
  const advice = (await harness.snapshot(AdvisoryDoc, conversationId, context))?.items ?? {};
  const identity = await harness.snapshot(AdvisoryIdentityDoc, conversationId, context);
  const obligations: ReviewSummary['obligations'] = [];
  for (const obligation of Object.values(document?.obligations ?? {})) {
    const waived = !!obligation.waiver && verdictPasses(obligation, plan);
    const current = waived || !!host && !!identity && await evidenceCurrent(host, { ...identity, signal: context.abortSignal }, obligation);
    obligations.push({ obligationId: obligation.obligationId, required: obligation.required,
      state: waived ? 'waived' : current && reviewSatisfied(obligation, plan, advice[obligation.requestId]) ? 'pass'
        : obligation.status === 'pending' ? 'pending' : current && obligation.verdict?.option === 'fail' && obligation.basis.planRevision === plan ? 'fail' : 'unknown',
      reason: waived ? obligation.waiver!.reason : null });
  }
  return { planRevision: plan, obligations };
}
