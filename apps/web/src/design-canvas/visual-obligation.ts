// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { visualObligationText } from './visual-obligation.text.js';
import { createElement as h } from 'react';
import type { VisualObligation } from '@aimo/contracts/web';

/**
 * Visual obligation card (aimo-continuation-integrity 4.8). Seen from `runId`, a review made by an earlier run is
 * history: it is labelled as a previous run and an unfinished obligation awaits the current review instead of repeating the old
 * run's blocked/revise state as if it were current.
 */
export interface VisualObligationView {
  title: string;
  status: string;
  awaitingCurrentReview: boolean;
  /** Current-run blockage because the last preview was not visible or not framed — an acquisition fault, not a geometry difference. */
  acquisitionBlocked: boolean;
  note?: string;
  latest?: { label: string; decision: string; observation: string };
}

/** Same wording as the Cloud visual message (visual-workflow.ts `message`). */
export const ACQUISITION_NOTE = visualObligationText.acquisitionNote;
const stateLabels: Record<VisualObligation['state'], string> = { pending: visualObligationText.pending, revise: visualObligationText.revise, passed: visualObligationText.passed, blocked: visualObligationText.blocked, waived: visualObligationText.waived };
const decisionLabels: Record<VisualObligation['reviews'][number]['decision'], string> = { pass: visualObligationText.passDecision, revise: visualObligationText.reviseDecision, blocked: visualObligationText.blockedDecision };

export function visualObligationView(obligation: VisualObligation, runId: string): VisualObligationView {
  const latest = obligation.reviews.at(-1);
  const earlier = !!latest && latest.runId !== runId;
  const awaitingCurrentReview = earlier && obligation.state !== 'passed' && obligation.state !== 'waived';
  // Mirrors the Cloud's acquisitionBlocked: only a current-run blocked review decides it; an earlier run's is history.
  const acquisitionBlocked = !earlier && obligation.state === 'blocked' && !!latest && (!latest.visible || !latest.framed);
  return {
    title: obligation.title,
    status: awaitingCurrentReview ? visualObligationText.awaitingReview : acquisitionBlocked ? visualObligationText.acquisitionBlocked : stateLabels[obligation.state],
    awaitingCurrentReview,
    acquisitionBlocked,
    ...(acquisitionBlocked ? { note: ACQUISITION_NOTE } : {}),
    ...(latest ? { latest: { label: earlier ? visualObligationText.earlier : visualObligationText.current, decision: decisionLabels[latest.decision], observation: latest.observation } } : {}),
  };
}

export function VisualObligationCard({ obligation, runId }: { obligation: VisualObligation; runId: string }) {
  const view = visualObligationView(obligation, runId);
  return h('article', { className: 'design-visual-obligation', 'data-awaiting-current-review': view.awaitingCurrentReview || undefined, 'data-acquisition-blocked': view.acquisitionBlocked || undefined },
    h('strong', {}, visualObligationText.titleStatus(view.title, view.status)),
    view.note && h('small', {}, visualObligationText.note(view.note)),
    view.latest && h('p', {}, h('span', { className: `design-visual-review-run is-${view.latest.label === visualObligationText.earlier ? 'earlier' : 'current'}` }, view.latest.label), visualObligationText.review(view.latest.decision, view.latest.observation)),
  );
}

/** Messages shown in a task's details: the task run's own, plus carried visual obligations projected into it. */
export function taskMessages<T extends { runId?: string }>(messages: readonly T[] | undefined, runId: string): T[] {
  return messages?.filter(message => message.runId === runId) ?? [];
}
