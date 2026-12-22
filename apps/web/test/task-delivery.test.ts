// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Run } from '@aimo/contracts/web';
import { TaskDeliveryStatus } from '../src/design-canvas/task-delivery.js';

test('task card shows the server frozen deadline and never invents one for old runs', () => {
  const old = { frozenInput: { deliveryProfile: 'short' } } as Run;
  assert.equal(renderToStaticMarkup(h(TaskDeliveryStatus, { run: old })), '');
  const run = { ...old, phase: 'terminal', outcome: 'cancelled', deliveryPolicy: { profile: 'long', admittedAt: '2026-10-21T10:00:00Z', deadlineAt: '2026-10-21T10:30:00Z', objectiveMs: 1800000 } } as Run;
  const html = renderToStaticMarkup(h(TaskDeliveryStatus, { run }));
  assert.ok(!/短任务|长任务|已冻结/.test(html));
  assert.ok(html.includes('2026-10-21T10:30:00Z'));
  assert.ok(html.includes('部分交付不代表全部条件已满足'));
  assert.ok(html.includes('到期或取消不视为成功'));
});
