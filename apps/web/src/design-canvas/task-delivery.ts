// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h } from 'react';
import type { Run } from '@aimo/contracts/web';

export function TaskDeliveryStatus({ run }: { run: Run }) {
  const policy = run.deliveryPolicy;
  if (!policy) return null; // Historical runs have no authoritative deadline.
  return h('section', { className: 'card-detail', 'aria-label': '任务交付时间' },
    h('p', {}, '目标截止 ', h('time', { dateTime: policy.deadlineAt }, policy.deadlineAt)),
    h('p', {}, '分批成果可先使用；部分交付不代表全部条件已满足。到期或取消不视为成功。'));
}
