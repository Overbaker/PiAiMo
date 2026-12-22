// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import { assertContract, type DesignEvaluation, type DesignStoryboardProjection, type DesignVerificationProjection } from '@aimo/contracts';
import { currentProjectId, openScenarioProject } from './workflow-helpers.js';

const digest = 'sha256:' + 'a'.repeat(64), oldDigest = 'sha256:' + 'b'.repeat(64);
const labels = { unknown: '未知', violated: '不满足', stale: '已过期', satisfied: '满足' };

function projection(projectId: string, verdict: DesignEvaluation['verdict']): DesignVerificationProjection {
  const counts = { satisfied: 0, violated: 0, unknown: 0, stale: 0 }; counts[verdict] = 1;
  return assertContract('DesignVerificationProjection', {
    scope: { projectId, sourceDigest: digest }, coverage: 'complete', readiness: verdict === 'satisfied' ? 'ready' : 'unresolved',
    criteria: [{ criterionId: 'FAR', requirementId: 'density', importance: 'required', targets: [{ projectId, resourceId: 'site-model', version: '1' }],
      definitionDigest: digest, source: { path: 'openspec/specs/density/spec.md', line: 1, title: '容积率不超过 3.5' },
      method: { kind: 'numeric', metric: 'far', unit: 'dimensionless', comparator: '<=', threshold: 3.5, tolerance: 0, aggregation: 'ratio' } }],
    evaluations: [{ criterionId: 'FAR', definitionDigest: digest, dependencyFingerprint: digest, verdict,
      reasonCode: verdict === 'unknown' ? 'missing_evidence' : verdict === 'stale' ? 'dependencies_changed' : 'threshold_comparison',
      evidenceRefs: verdict === 'unknown' ? [] : ['measurement-v1'], evaluatedAt: new Date().toISOString(),
      nextAction: verdict === 'violated' ? 'correct_condition' : 'check_condition', expected: 3.5, unit: 'dimensionless',
      ...(verdict === 'unknown' ? {} : { observed: verdict === 'violated' ? 3.6 : 3.4 }) }],
    counts: { required: counts, advisory: { satisfied: 0, violated: 0, unknown: 0, stale: 0 } }, issues: [], generatedAt: new Date().toISOString(),
  });
}

function story(projectId: string, revision = 0): DesignStoryboardProjection {
  const ref = { projectId, kind: 'criterion' as const, id: 'FAR', version: oldDigest };
  return assertContract('DesignStoryboardProjection', { projectId, sourceDigest: revision ? oldDigest : digest, available: true, issues: [], chapters: [
    { chapterId: 'massing', caption: '体量研究', status: 'draft', refs: [ref], references: [{ ref, historical: { ref, title: '早期条件', text: '原方案保留庭院，容积率阈值为 3.5。' } }], issues: [] },
    { chapterId: 'comparison', caption: revision ? '外部更新的比较标题' : '方案比较', status: 'draft', refs: [], references: [], issues: [{ code: 'decision_not_recorded', message: 'No confirmed decision rationale is recorded.' }] },
  ] });
}

async function mockReadModels(page: Page) {
  const state = { verdict: 'unknown' as DesignEvaluation['verdict'], revision: 0, unavailable: false, writes: [] as string[] };
  await page.route('**/api/v1/projects/*/design-verification*', async route => {
    const projectId = new URL(route.request().url()).pathname.split('/')[4]!;
    if (state.unavailable) { await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'design_basis_unavailable', category: 'capability', message: 'Design source unavailable' }) }); return; }
    await route.fulfill({ json: projection(projectId, state.verdict) });
  });
  await page.route('**/api/v1/projects/*/design-storyboard', async route => {
    const projectId = new URL(route.request().url()).pathname.split('/')[4]!;
    if (route.request().method() === 'PUT') { await route.fulfill({ status: 409, json: { code: 'storyboard_conflict', category: 'conflict', message: '叙事源版本已变化' } }); return; }
    await route.fulfill({ json: story(projectId, state.revision) });
  });
  page.on('request', request => {
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) && /\/(runs|actions|document-actions|design-storyboard|design-relations)(\/|$)/.test(new URL(request.url()).pathname)) state.writes.push(request.url());
  });
  return state;
}

// UI integration uses controlled authorized read-model responses. Host measurements and GH acceptance
// are separate tests; no screenshot, JSON fixture, or terminal run is treated as measurement evidence.
test('FAR unknown → violated → stale → satisfied controls auto presentation and preserves problems in manual presentation', async ({ page }) => {
  const state = await mockReadModels(page);
  await openScenarioProject(page, '条件与成果视图');
  await page.getByRole('button', { name: /^设计依据 ·/ }).click();
  const basis = page.getByRole('complementary', { name: '设计依据详情' });
  const criterion = basis.locator('[data-criterion-id="FAR"]');
  const canvas = page.getByRole('region', { name: '分层设计画布' });
  await criterion.locator('summary').click();
  await expect(criterion).toContainText('尚无可用证据');
  await expect(canvas).toHaveClass(/view-working/);
  for (const verdict of ['violated', 'stale', 'satisfied'] as const) {
    state.verdict = verdict;
    await basis.getByRole('button', { name: '刷新依据', exact: true }).click();
    await expect(criterion.locator('summary')).toHaveText(`FAR · ${labels[verdict]} · 必需`);
    await expect(canvas).toHaveClass(verdict === 'satisfied' ? /view-present/ : /view-working/);
    if (verdict === 'violated') await expect(criterion).toContainText('观测：3.6；条件：<= 3.5 dimensionless');
  }
  state.verdict = 'stale';
  await basis.getByRole('button', { name: '刷新依据', exact: true }).click();
  await expect(canvas).toHaveClass(/view-working/);
  await page.getByRole('radio', { name: '呈现视图', exact: true }).check();
  await expect(canvas).toHaveClass(/view-present/);
  await expect(criterion.locator('summary')).toHaveText('FAR · 已过期 · 必需');
  await expect(criterion).toContainText('要求、目标或输入已变化');
  expect(state.writes, 'reprojection and view changes never execute, adopt, or rewrite design sources').toEqual([]);
});

test('storyboard drafts survive drawer switches and source refresh while historical and current claims remain distinct', async ({ page }) => {
  const state = await mockReadModels(page);
  state.verdict = 'violated';
  await openScenarioProject(page, '设计叙事与当前条件');
  await page.getByRole('button', { name: '设计过程', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '设计过程详情' });
  await expect(panel.getByRole('textbox')).toHaveCount(2);
  await panel.getByRole('textbox').first().fill('保留庭院的体量草稿');
  await panel.getByRole('button', { name: '下移', exact: true }).first().click();
  await expect(panel.getByRole('textbox').first()).toHaveValue('方案比较');
  await expect(panel.getByRole('textbox').nth(1)).toHaveValue('保留庭院的体量草稿');
  await expect(panel).toContainText('原方案保留庭院，容积率阈值为 3.5。');
  await expect(panel).toContainText('尚无已确认的决定理由');
  await panel.getByRole('button', { name: '当前条件：不满足 · 定义已变化', exact: true }).click();
  const basis = page.getByRole('complementary', { name: '设计依据详情' });
  await expect(basis.locator('[data-criterion-id="FAR"]')).toHaveAttribute('open', '');
  await expect(basis.locator('[data-criterion-id="FAR"] summary')).toHaveText('FAR · 不满足 · 必需');
  await basis.getByRole('button', { name: '关闭设计依据', exact: true }).click();
  await expect(basis).toBeHidden();
  await page.getByRole('button', { name: '设计过程', exact: true }).click();
  await expect(panel.getByRole('textbox').nth(1)).toHaveValue('保留庭院的体量草稿');
  state.revision++;
  await panel.getByRole('button', { name: '读取最新叙事', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('源文件已变化');
  await expect(panel.getByRole('textbox').first()).toHaveValue('方案比较');
  await expect(panel.getByRole('textbox').nth(1)).toHaveValue('保留庭院的体量草稿');
  expect(state.writes, 'local editing alone does not write anything').toEqual([]);
  await panel.getByRole('button', { name: '保存叙事草稿', exact: true }).click();
  await expect(panel).toContainText('本地草稿已保留');
  await expect(panel.getByRole('textbox').nth(1)).toHaveValue('保留庭院的体量草稿');
  expect(state.writes.length).toBe(1);
  expect(state.writes[0]).toContain('/design-storyboard');
  await page.reload();
  await page.getByRole('button', { name: '设计过程', exact: true }).click();
  await expect(panel.getByRole('textbox').first()).toHaveValue('体量研究');
  await expect(panel.getByRole('textbox').nth(1)).toHaveValue('外部更新的比较标题');
});

test('source outage retains history and removes automatic verified emphasis', async ({ page }) => {
  const state = await mockReadModels(page); state.verdict = 'satisfied';
  await openScenarioProject(page, '依据失联');
  await page.getByRole('button', { name: /^设计依据 ·/ }).click();
  const basis = page.getByRole('complementary', { name: '设计依据详情' });
  await expect(page.getByRole('region', { name: '分层设计画布' })).toHaveClass(/view-present/);
  state.unavailable = true;
  await basis.getByRole('button', { name: '刷新依据', exact: true }).click();
  await expect(basis.getByRole('status')).toContainText('完整性未知');
  await expect(basis).toContainText('历史结果保留');
  await expect(page.getByRole('region', { name: '分层设计画布' })).toHaveClass(/view-working/);
  expect(await currentProjectId(page)).toBeTruthy();
  expect(state.writes).toEqual([]);
});
