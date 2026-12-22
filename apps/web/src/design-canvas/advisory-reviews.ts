// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { interfaceError } from './interface-error.js';
import { advisoryReviewsText } from './advisory-reviews.text.js';
import { createElement as h, useEffect, useState } from 'react';
import type { AdvisoryReviews } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';


export function AdvisoryReviewControls({ api, conversationId, frozen }: { api: ApiClient; conversationId: string; frozen?: boolean }) {
  const [reviews, setReviews] = useState<AdvisoryReviews>();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setReviews(undefined); setError(''); setReasons({});
    void api.request<AdvisoryReviews>('getAdvisoryReviews', { params: { conversationId }, signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setReviews(value); }, failure => { if (!controller.signal.aborted) setError(interfaceError(failure, String(failure))); });
    return () => controller.abort();
  }, [api, conversationId, refresh]);
  const waive = async (obligationId: string) => {
    setBusy(true); setError('');
    try { setReviews(await api.request<AdvisoryReviews>('waiveAdvisoryReviews', { params: { conversationId },
      body: { waive: [{ obligationId, reason: reasons[obligationId]?.trim() }] } })); }
    catch (failure) { setError(interfaceError(failure, String(failure))); }
    finally { setBusy(false); }
  };
  return h('section', { 'aria-label': advisoryReviewsText.title },
    h('strong', {}, advisoryReviewsText.title),
    h('button', { type: 'button', disabled: busy, onClick: () => setRefresh(value => value + 1) }, advisoryReviewsText.refresh),
    error && h('p', { role: 'alert' }, error),
    ...(reviews?.obligations ?? []).filter(obligation => obligation.required).map(obligation => h('article', { key: obligation.obligationId },
      h('span', {}, advisoryReviewsText.obligationLabel(obligation.obligationId, advisoryReviewsText[obligation.state])),
      obligation.reason && h('p', {}, obligation.reason),
      !['pass', 'waived'].includes(obligation.state) && h('form', { onSubmit: (event: { preventDefault(): void }) => { event.preventDefault(); void waive(obligation.obligationId); } },
        h('input', { 'aria-label': advisoryReviewsText.reasonLabel(obligation.obligationId), required: true, maxLength: 2000, value: reasons[obligation.obligationId] ?? '',
          onChange: (event: { target: { value: string } }) => setReasons(previous => ({ ...previous, [obligation.obligationId]: event.target.value })) }),
        h('button', { type: 'submit', disabled: frozen || busy || !reasons[obligation.obligationId]?.trim() }, advisoryReviewsText.waive)))),
  );
}
