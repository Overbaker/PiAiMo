// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { validateHybridResult } from '@aimo/contracts/web';
import type { HybridResult } from '@aimo/contracts/web';
import { HybridResultView, hybridStatus } from '../src/design-canvas/hybrid-result-card.js';

const partial: HybridResult = {
  schemaVersion: 'aimo/hybrid-result/v1', title: '展亭屋盖', assemblyRevision: 'a2', intentRevision: 'i1', profile: { id: 'roof-eval', version: 2, hash: 'sha256:' + 'a'.repeat(64), unit: 'm' },
  previews: { reference: { artifactId: 'ref', version: 1 }, current: { artifactId: 'cur', version: 1 } },
  parts: [
    { partId: 'roof', label: '屋盖', required: true, representation: 'differentiable', derivative: 'analytic', residualMesh: false, parameters: [{ name: 'rise', value: 3, unit: 'm', min: 0.5, max: 8, affects: ['屋盖', '檐口'] }], unmet: [], metrics: [{ id: 'surface.p95', value: 0.05, threshold: 0.3, unit: 'm', passed: true }] },
    { partId: 'ornament', label: '装饰', required: true, representation: 'mesh', derivative: 'none', residualMesh: true, parameters: [], unmet: ['required_edit_capability_missing'], metrics: [{ id: 'opening.window-0', value: 0.4, threshold: 0.05, unit: 'ratio', passed: false }] },
  ],
  metrics: [{ id: 'surface.mean', value: 0.02, threshold: null, unit: 'm', passed: null }], unmet: ['ornament:required_edit_capability_missing'], evaluationPassed: true, fullyParametric: false, status: 'partial',
  convergence: [{ round: 1, score: 0.4 }, { round: 2, score: 0.1 }, { round: 3, score: 0.05 }], candidates: [{ id: 'c1', label: '候选 1', score: 0.05, accepted: true }, { id: 'c2', label: '候选 2', score: 0.2, accepted: false }],
  stop: { reason: 'no_progress', usage: { solverIterations: 900, modelCalls: 2 } }, provenance: { sources: ['ref'], generator: null, bypass: true },
};
const render = (result: HybridResult) => renderToStaticMarkup(h(HybridResultView, { result, preview: (ref, role) => h('span', { className: 'preview-probe' }, `${role}:${ref?.artifactId ?? 'none'}`) }));

test('a partially editable result shows reference vs current, stages, controls, residual mesh, errors and unmet items', () => {
  const html = render(validateHybridResult(partial));
  assert.match(html, /参考:ref/); assert.match(html, /当前:cur/); assert.match(html, /当前 · a2/);
  assert.match(html, /部分可编辑 · 1\/2 个部位 · 未达成 1 项/);
  assert.doesNotMatch(html, /全部要求已满足/, 'display success is never called full parameterization');
  assert.match(html, /近似区域 · 仅网格/); assert.match(html, /is-approximate/);
  assert.match(html, /表示阶段：可微/); assert.match(html, /解析导数/); assert.match(html, /影响 屋盖、檐口/);
  assert.match(html, /opening\.window-0/); assert.match(html, /未通过/); assert.match(html, /仅报告，不作判定/);
  assert.match(html, /未达成 1 项/); assert.match(html, /ornament:required_edit_capability_missing/);
  assert.match(html, /收敛 3 轮/); assert.match(html, /候选 1 · 0\.050 · 已接纳/); assert.match(html, /使用已有网格（非生成）/);
});

test('the completeness label is recomputed from parts even if a producer claims otherwise', () => {
  const claimed = { ...partial, fullyParametric: true, status: 'complete' as const };
  assert.throws(() => validateHybridResult(claimed), /hybrid_result_invalid: \/fullyParametric/);
  assert.equal(hybridStatus(claimed).tone, 'partial');
  assert.doesNotMatch(render(claimed), /全部要求已满足/);
  const complete = validateHybridResult({ ...partial, parts: [partial.parts[0]!, { ...partial.parts[1]!, required: false, unmet: [] }], unmet: [], fullyParametric: true, status: 'complete' });
  assert.match(render(complete), /全部要求已满足 · 可编辑/);
});
