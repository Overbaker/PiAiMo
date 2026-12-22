// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, AuthSession, Board, CanvasTaskArea, CanvasVisualAction, ParameterProgram, Project, TargetAddress } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';

function fixture(t: { after(fn: () => void): void }) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const project: Project = { projectId: 'project', name: 'P', defaultBoardId: 'board', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), settings: { approvalMode: 'yolo', revision: 3 } };
  let area = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['c'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [], approvalMode: 'ask' }, collapsed: false, createdAt: project.createdAt, updatedAt: project.updatedAt } as CanvasTaskArea;
  const board = { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [] } as unknown as Board;
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  const requests: { operation: string; body?: any }[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    requests.push({ operation, body: structuredClone(options?.body) });
    if (operation === 'getProject') return structuredClone(project) as T;
    if (operation === 'updateProjectSettings') {
      const body = options!.body as { approvalMode: 'ask' | 'yolo'; expectedRevision: number };
      if (body.expectedRevision !== project.settings!.revision) throw new ApiFailure(409, { code: 'project_settings_conflict', category: 'conflict', message: 'stale', retryPolicy: 'never', traceId: 'test' });
      project.settings = { approvalMode: body.approvalMode, revision: body.expectedRevision + 1 }; return structuredClone(project) as T;
    }
    if (operation === 'getBoard') return board as T;
    if (operation === 'getConversation') return { conversationId: 'c', projectId: 'project', title: 'Discussion', createdAt: project.createdAt, updatedAt: project.updatedAt, messages: [], currentRun: null, eventCursor: 0 } as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...options!.body as Partial<CanvasTaskArea>, revision: area.revision + 1 }; return area as T; }
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    if (operation === 'listDesignWorkflows') return { workflows: [] } as T;
    if (operation === 'getWorkingSet') return { revision: 0, entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') return { area, receipt: { runId: 'r', conversationId: 'c', phase: 'accepted' } } as T;
    throw Error(operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  t.after(() => controller.dispose());
  return { api, project, requests, controller };
}

test('load project mode, PATCH current revision, and refresh a conflict without overwriting the winner', async t => {
  const f = fixture(t); await f.controller.load();
  assert.equal(f.controller.projectApprovalMode(), 'yolo');
  await f.controller.setProjectApprovalMode('ask');
  assert.deepEqual(f.requests.find(r => r.operation === 'updateProjectSettings')!.body, { approvalMode: 'ask', expectedRevision: 3 });
  assert.equal(f.controller.projectApprovalMode(), 'ask');
  f.project.settings = { approvalMode: 'yolo', revision: 5 };
  await assert.rejects(f.controller.setProjectApprovalMode('ask'), /stale/);
  assert.equal(f.controller.projectApprovalMode(), 'yolo');
  assert.equal(f.controller.state.projectSettings!.revision, 5);
  assert.equal(f.requests.filter(r => r.operation === 'updateProjectSettings').length, 2);
  f.controller.dispose(); await assert.rejects(f.controller.setProjectApprovalMode('ask'), /已切换/);
});

test('parameter programs send the project mode and retries preserve the submitted value', async t => {
  const f = fixture(t); await f.controller.load();
  const target = { kind: 'router', deviceId: 'device' } as unknown as TargetAddress;
  f.controller.programTargets = async () => [{ target, label: 'test' }];
  const artifact = { artifactId: 'program', version: 1 } as Artifact;
  const program = { title: 'P', execution: { kind: 'operation' } } as ParameterProgram;
  const request = f.api.request.bind(f.api); let loseResponse = true;
  f.api.request = async <T>(operation: Parameters<ApiClient['request']>[0], options?: Parameters<ApiClient['request']>[1]) => {
    const result = await request<T>(operation, options);
    if (operation === 'submitCanvasVisualAction' && loseResponse) { loseResponse = false; throw new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'lost', retryPolicy: 'retry_same_request', traceId: 'test' }); }
    return result;
  };
  await assert.rejects(f.controller.submitParameterProgram('a', artifact, program, target, 'request'), /lost/);
  await f.controller.setProjectApprovalMode('ask');
  await f.controller.submitParameterProgram('a', artifact, program, target, 'request');
  assert.deepEqual(f.requests.filter(r => r.operation === 'submitCanvasVisualAction')[0]!.body, f.requests.filter(r => r.operation === 'submitCanvasVisualAction')[1]!.body);
  const action = f.requests.find(r => r.operation === 'submitCanvasVisualAction')!.body as CanvasVisualAction;
  assert.equal(action.intent.approvalMode, 'yolo');
  assert.deepEqual(action.intent.programArtifactRef, { artifactId: 'program', version: 1 });
  assert.ok(f.requests.filter(r => r.operation === 'updateCanvasTaskArea').every(r => !('approvalMode' in r.body.draft)));
});
