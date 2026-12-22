// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AuthSession, CanvasTaskArea, CanvasVisualAction, WorkerModelCatalog } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { resolveCanvasShortcut } from '../src/design-canvas/keyboard-shortcuts.js';
import { workerModelKey, workerRunConfig } from '../src/design-canvas/worker-model.js';
import { projectTitle, startIntent } from '../src/stitch-landing.js';

const catalog: WorkerModelCatalog = { enabled: true, models: [{ provider: 'openai-codex', id: 'gpt-6-sol' }, { provider: 'anthropic', id: 'claude-opus-5-5' }] };

test('canvas shortcuts use physical keys and only act on a selection when one exists', () => {
  assert.deepEqual(resolveCanvasShortcut({ key: 'ç', code: 'KeyC', altKey: true }, true), { kind: 'reference' });
  assert.deepEqual(resolveCanvasShortcut({ key: '√', code: 'KeyV', altKey: true }, true), { kind: 'compare' });
  assert.equal(resolveCanvasShortcut({ key: 'Delete', code: 'Delete' }, false), undefined);
  assert.deepEqual(resolveCanvasShortcut({ key: 'Backspace', code: 'Backspace' }, true), { kind: 'delete' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'v', code: 'KeyV', metaKey: true }, false), { kind: 'paste' });
  assert.equal(resolveCanvasShortcut({ key: 'c', code: 'KeyC' }, true), undefined, 'plain C no longer duplicates export');
  assert.equal(resolveCanvasShortcut({ key: 'r', code: 'KeyR', ctrlKey: true }, true), undefined, 'browser reload is never intercepted');
  assert.deepEqual(resolveCanvasShortcut({ key: '!', code: 'Digit1', shiftKey: true }, false), { kind: 'fit' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true }, false), { kind: 'export' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'ArrowLeft', code: 'ArrowLeft' }, true), { kind: 'nudge', dx: -10, dy: 0 });
  assert.equal(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, false), undefined);
});

test('worker model choice only narrows routing to a model the service offers', () => {
  const locked = workerRunConfig(catalog, workerModelKey(catalog.models[1]!));
  assert.deepEqual(locked, { allowedModels: [catalog.models[1]] });
  assert.equal(workerRunConfig(catalog, undefined), undefined);
  assert.equal(workerRunConfig(catalog, 'openai-codex/retired-model'), undefined);
  assert.equal(workerRunConfig({ ...catalog, enabled: false }, workerModelKey(catalog.models[0]!)), undefined);
});

test('landing prompts become the first task with the chosen mode instead of only a project name', () => {
  assert.equal(projectTitle('  为南向办公立面设计一套按日照角度渐变的参数化遮阳百叶，并给出对比\n第二行'), '为南向办公立面设计一套按日照角度渐变的参数化遮阳…');
  assert.equal(projectTitle('   ', 'zh'), '新设计探索');
  assert.equal(projectTitle('   ', 'en'), 'New design');
  assert.equal(startIntent(' 双曲面屋顶 ', 'parametric', 'zh'), '双曲面屋顶\n\n任务类型：参数化建模');
  assert.equal(startIntent(' Hypar roof ', 'parametric', 'en'), 'Hypar roof\n\nTask type: Parametric');
});

test('canvas submissions carry the selected worker model to the service', async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['discussion'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-23T00:00:00Z', updatedAt: '2026-09-23T00:00:00Z' };
  const submitted: CanvasVisualAction[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [], relations: [] } as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...(options!.body as Partial<CanvasTaskArea>), revision: area.revision + 1 }; return area as T; }
    if (operation === 'getWorkingSet') return { conversationId: 'discussion', revision: 0, entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') { submitted.push(options!.body as CanvasVisualAction); area = { ...area, revision: area.revision + 1, runRefs: ['run'] }; return { area, receipt: { runId: 'run', phase: 'accepted', outcome: null, acceptedAt: '2026-09-23T00:00:00Z' } } as T; }
    if (operation === 'getRun') throw Error('not needed');
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [area]; controller.selectArea('a');
  controller.state.projectExtensionProfile = { revision: 0, extensions: ['aimo-core', 'workers'] };
  controller.state.workerModels = catalog;
  controller.setWorkerModel(workerModelKey(catalog.models[0]!));
  await controller.submit('生成两种立面方案');
  assert.equal(submitted.length, 1);
  assert.deepEqual(submitted[0]!.intent.workerConfig, { allowedModels: [catalog.models[0]] });
  assert.equal(values.get('aimo.canvas.workerModel'), 'openai-codex/gpt-6-sol');
});

test('the public entry points no longer ship a password-free login or unescaped user markup', () => {
  const dev = readFileSync(new URL('../dev.mjs', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app.ts', import.meta.url), 'utf8');
  const landing = readFileSync(new URL('../src/stitch-landing.ts', import.meta.url), 'utf8');
  assert.equal(dev.includes('test-login'), false);
  assert.equal(app.includes('test-login'), false);
  assert.doesNotMatch(app, /credential\.value\s*=\s*'[^']/);
  assert.equal(landing.includes('innerHTML'), false);
  for (const borrowed of ['Stitch can make mistakes', 'Powered by Gemini']) {
    assert.equal(readFileSync(new URL('../src/design-canvas/dialogue-dock.ts', import.meta.url), 'utf8').includes(borrowed) || landing.includes(borrowed), false);
  }
});

test('retrying after a lost response resends the same request instead of creating a second task', async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['discussion'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-23T00:00:00Z', updatedAt: '2026-09-23T00:00:00Z' };
  const requestIds: string[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [], relations: [] } as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...(options!.body as Partial<CanvasTaskArea>), revision: area.revision + 1 }; return area as T; }
    if (operation === 'getWorkingSet') return { conversationId: 'discussion', revision: 0, entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') {
      requestIds.push((options!.body as CanvasVisualAction).clientRequestId);
      if (requestIds.length === 1) throw new TypeError('network connection lost');
      area = { ...area, revision: area.revision + 1, runRefs: ['run'] };
      return { area, receipt: { runId: 'run', phase: 'accepted', outcome: null, acceptedAt: '2026-09-23T00:00:00Z' } } as T;
    }
    if (operation === 'getRun') throw Error('not needed');
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [area]; controller.selectArea('a');
  await assert.rejects(controller.submit('生成两种立面方案'), /network connection lost/);
  await controller.submit('生成两种立面方案');
  assert.equal(requestIds.length, 2);
  assert.equal(requestIds[0], requestIds[1]);
});
