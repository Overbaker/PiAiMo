// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { continuationFactsText } from './continuation-facts.text.js';
import { createElement as h, useState } from 'react';
import type { ContinuationFact, ContinuationFactPage, Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';

const stateLabels: Partial<Record<string, string>> = { requires_reconciliation: continuationFactsText.reconciliation, requires_repair: continuationFactsText.repair, requires_user: continuationFactsText.user };
const short = (value: string): string => value.slice(0, 8);
export interface ContinuationNoticeItem { key: string; label: string; source: string }
export interface ContinuationNotice { title: string; items: ContinuationNoticeItem[]; remaining: number }

/** "From the previous run" only for the direct predecessor; facts from further back in the chain say so. */
export function continuationFactItem(fact: ContinuationFact, predecessor?: string): ContinuationNoticeItem {
  return { key: fact.executionId, label: continuationFactsText.execution(short(fact.executionId), stateLabels[fact.state] ?? continuationFactsText.unresolved, fact.code), source: fact.originRunId === predecessor ? continuationFactsText.previous(short(fact.originRunId)) : continuationFactsText.earlier(short(fact.originRunId)) };
}

/**
 * 3.13: facts earlier runs left unresolved, frozen when this continuation started. Informational only: the run keeps
 * working and nothing here asks the user to act. Runs admitted before explicit ancestry show it too.
 */
export function continuationNotice(run: Pick<Run, 'continuationOfRunId' | 'continuationFacts' | 'continuationFactCount'>): ContinuationNotice | undefined {
  const facts = run.continuationFacts ?? [], total = Math.max(run.continuationFactCount ?? 0, facts.length);
  if (!total) return undefined;
  return { title: continuationFactsText.title(total), items: facts.map(fact => continuationFactItem(fact, run.continuationOfRunId)), remaining: total - facts.length };
}

export function ContinuationFactsNotice({ run, controller }: { run: Run; controller?: Pick<DesignCanvasController, 'api'> }) {
  const notice = continuationNotice(run);
  const [more, setMore] = useState<{ items: ContinuationNoticeItem[]; next?: number }>({ items: [], next: notice && notice.remaining > 0 ? notice.items.length : undefined });
  const [loading, setLoading] = useState(false);
  if (!notice) return null;
  const load = async () => {
    if (!controller || more.next === undefined || loading) return;
    setLoading(true);
    try {
      const page = await controller.api.request<ContinuationFactPage>('getRunContinuationFacts', { params: { id: run.runId }, query: { offset: more.next } });
      setMore(current => ({ items: [...current.items, ...page.facts.map(fact => continuationFactItem(fact, run.continuationOfRunId))], ...(page.nextOffset !== undefined ? { next: page.nextOffset } : {}) }));
    } catch { /* The bounded view stays; the facts remain available to the model. */ }
    finally { setLoading(false); }
  };
  const items = [...notice.items, ...more.items], rest = Math.max(0, notice.items.length + notice.remaining - items.length);
  return h('details', { className: 'task-card-continuation card-detail', role: 'note' },
    h('summary', {}, notice.title),
    h('p', {}, continuationFactsText.hint),
    h('ul', {}, ...items.map(item => h('li', { key: item.key }, h('span', {}, item.label), h('small', {}, item.source)))),
    rest > 0 && (controller && more.next !== undefined
      ? h('button', { type: 'button', className: 'task-card-continuation-more', disabled: loading, onClick: () => void load() }, loading ? continuationFactsText.loading : continuationFactsText.showRemaining(rest))
      : h('small', {}, continuationFactsText.remaining(rest))));
}
