// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AccountUsage } from '@aimo/contracts/web';
import { AccountUsageDetails } from '../src/ui/account-usage.js';

const usage: AccountUsage = {
  asOf: '2026-10-21T10:31:00Z', periodStart: '2026-10-08T00:00:00Z', periodEnd: '2026-10-21T10:00:00Z',
  scope: 'durable-assistant-and-workers', currency: 'USD', costBasis: 'recorded-catalog-estimate',
  calls: 3, inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10, totalTokens: 430,
  estimatedCostUsd: 0.01234, missingCostCalls: 1, excluded: ['auxiliary-model-calls', 'legacy-conversations'], models: [],
};

test('avatar details distinguish tokens, cached usage, recorded cost estimate and missing costs', () => {
  const html = renderToStaticMarkup(createElement(AccountUsageDetails, { usage }));
  for (const value of ['430', '缓存读取', '300', '缓存写入', '10', '$0.0123', '不是实际扣款', '缺少费用记录', '画布操作', '不含其他辅助模型调用', '统计时间']) assert.ok(html.includes(value), value);
});

test('a real empty account explicitly displays no recorded calls', () => {
  const html = renderToStaticMarkup(createElement(AccountUsageDetails, { usage: { ...usage, calls: 0, missingCostCalls: 0, estimatedCostUsd: 0, periodStart: null, periodEnd: null } }));
  assert.match(html, /暂无已记录的模型调用/);
  assert.doesNotMatch(html, /缺少费用记录|记录范围/);
});
