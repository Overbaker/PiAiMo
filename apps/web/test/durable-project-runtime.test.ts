// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, BarrierPlan, Project, RouteOperation } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { ProjectRuntimeController } from '../src/design-canvas/project-runtime-state.js';
import { ProjectRuntimePanel, runtimeLabel } from '../src/design-canvas/project-runtime-control.js';

const project: Project = { projectId: 'project', name: 'Design', defaultBoardId: 'board', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), defaultRuntime: 'legacy-0.85', canManageRuntime: true };
const plan: BarrierPlan = { projectId: 'project', barrierId: 'barrier', conversationIds: ['c1', 'c2'], runIds: ['r1'], abortedRunIds: [], closedConversationIds: [], status: 'draining', startedAt: new Date(0).toISOString(), dryRun: true };
function fixture() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  let changed = 0;
  const controller = new ProjectRuntimeController(api, 'project', async () => { changed++; }); controller.accept(project);
  const render = () => renderToStaticMarkup(createElement(ProjectRuntimePanel, { state: controller.snapshot(), controller }));
  return { api, controller, render, changes: () => changed };
}

test('runtime control shows the project default and previews counts before a separate confirmation', async () => {
  const f = fixture(); const operations: { operation: RouteOperation; body?: unknown }[] = [];
  f.api.request = async <T>(operation: RouteOperation, options?: { params?: Record<string, string>; body?: unknown }) => {
    assert.deepEqual(options?.params, { projectId: 'project' }); operations.push({ operation, body: options?.body });
    return (options?.body as { dryRun: boolean })?.dryRun ? plan as T : { ...plan, status: 'complete', dryRun: false } as T;
  };
  assert.match(f.render(), /当前默认：旧运行时/); assert.doesNotMatch(f.render(), /确认切换/);
  await f.controller.confirm(); assert.equal(operations.length, 0);
  await f.controller.preview();
  assert.deepEqual(operations, [{ operation: 'cutoverProjectRuntime', body: { dryRun: true } }]);
  assert.match(f.render(), /2 个会话将变为只读，1 个未完成的旧运行将被停止/); assert.match(f.render(), /确认切换/);
  assert.equal(f.changes(), 0); assert.equal(f.controller.snapshot().defaultRuntime, 'legacy-0.85');
  await f.controller.confirm();
  assert.deepEqual(operations[1], { operation: 'cutoverProjectRuntime', body: { dryRun: false } });
  assert.match(f.render(), /当前默认：Durable/); assert.doesNotMatch(f.render(), /确认切换/); assert.equal(f.changes(), 1);
  f.controller.dispose();
});

test('rollback is hidden and stale actions make no request while Durable is the sole runtime', async () => {
  const f = fixture(); f.controller.accept({ ...project, defaultRuntime: 'durable-1' });
  f.api.request = async () => { throw Error('Rollback must make no request'); };
  assert.doesNotMatch(f.render(), /回滚/);
  await f.controller.rollback(); assert.equal(f.controller.snapshot().defaultRuntime, 'durable-1'); assert.equal(f.changes(), 0);
  assert.equal(f.controller.snapshot().error, undefined);
  assert.equal(runtimeLabel('durable-1'), 'Durable'); assert.equal(runtimeLabel('legacy-0.85'), '旧运行时');
  f.controller.dispose();
});

test('non-administrators see the default without actionable cutover, confirmation or rollback controls', async () => {
  const f = fixture(); f.controller.accept({ ...project, canManageRuntime: false });
  f.api.request = async () => { throw Error('Unauthorized control must make no request'); };
  assert.match(f.render(), /仅项目管理员/); assert.doesNotMatch(f.render(), /切换到 Durable|确认切换|>回滚</);
  await f.controller.preview(); await f.controller.confirm(); await f.controller.rollback(); assert.equal(f.changes(), 0);
  f.controller.dispose();
});

test('single-flight preview disables controls and keeps the confirmed default on a failed cutover', async () => {
  const f = fixture(); let release!: () => void, calls = 0;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  f.api.request = async <T>() => { calls++; await waiting; return plan as T; };
  const pending = f.controller.preview(); await f.controller.preview(); await f.controller.rollback();
  assert.equal(calls, 1); assert.match(f.render(), /disabled/); release(); await pending;
  f.api.request = async () => { throw Error('切换未完成'); };
  await f.controller.confirm(); assert.match(f.render(), /role="alert"/); assert.match(f.render(), /切换未完成/);
  assert.equal(f.controller.snapshot().defaultRuntime, 'legacy-0.85'); assert.equal(f.controller.snapshot().plan, undefined); assert.equal(f.changes(), 0);
  f.controller.dispose();
});

test('a response from another project or a changed browser account never enables confirmation or changes defaults', async () => {
  const f = fixture(); f.api.request = async <T>() => ({ ...plan, projectId: 'foreign' }) as T;
  await f.controller.preview(); assert.match(f.render(), /不匹配/); assert.equal(f.controller.snapshot().plan, undefined);
  let release!: () => void;
  f.api.request = async <T>() => { await new Promise<void>(resolve => { release = resolve; }); return plan as T; };
  const pending = f.controller.preview(); f.api.session = { ...f.api.session!, principal: { ...f.api.session!.principal, principalId: 'other' } };
  release(); await pending; assert.equal(f.controller.snapshot().plan, undefined); assert.equal(f.changes(), 0);
  f.controller.dispose();
});

test('opening runtime settings reads the server default and refuses stale confirmation after refresh', async () => {
  const f = fixture(); f.api.request = async <T>() => plan as T; await f.controller.preview();
  f.api.request = async <T>(operation: RouteOperation, options?: { params?: Record<string, string> }) => {
    assert.equal(operation, 'getProject'); assert.deepEqual(options?.params, { id: 'project' }); return { ...project, defaultRuntime: 'durable-1' } as T;
  };
  await f.controller.refresh(); assert.equal(f.controller.snapshot().defaultRuntime, 'durable-1'); assert.equal(f.controller.snapshot().plan, undefined);
  f.controller.dispose();
});
