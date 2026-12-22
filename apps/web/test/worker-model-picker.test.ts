// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkerModelPicker } from '../src/design-canvas/worker-model-picker.js';
import { workerRunConfig } from '../src/design-canvas/worker-model.js';
const models = ['deepseek/deepseek-v4.1-flash-1017', 'xiaomi/mimo-v2.6-pro', 'xiaomi/mimo-v2.6-pro-ultraspeed'].map(id => ({ provider: 'openrouter', id }));
test('worker selector shows the three models and submits only the selected allowed reference', () => {
  const catalog = { enabled: true, models }, selected = 'openrouter/xiaomi/mimo-v2.6-pro-ultraspeed';
  const html = renderToStaticMarkup(h(WorkerModelPicker, { catalog, selected, disabled: false, onChange() {} }));
  for (const label of ['DeepSeek Flash', 'MiMo V2.6 Pro', 'MiMo V2.6 Pro UltraSpeed', '自动选择', '主对话模型保持不变']) assert.ok(html.includes(label));
  assert.match(html, /selected=""/);
  assert.deepEqual(workerRunConfig(catalog, selected), { allowedModels: [models[2]] });
  assert.equal(workerRunConfig(catalog, undefined), undefined);
});
test('worker selector cannot alter a running task and hides when no workers are configured', () => {
  assert.match(renderToStaticMarkup(h(WorkerModelPicker, { catalog: { enabled: true, models }, disabled: true, onChange() {} })), /disabled=""/);
  assert.equal(renderToStaticMarkup(h(WorkerModelPicker, { catalog: { enabled: false, models: [] }, disabled: false, onChange() {} })), '');
});
