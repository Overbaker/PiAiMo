// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 7.1 client guards around admission: a visual action keeps one request identity until the service
// settles it, pending work is scoped to the account, and recovery/decision clicks never multiply requests.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession, CanvasTaskArea, CanvasVisualAction, Run } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';

const session = (principalId: string) => ({ principal: { principalId }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' }) as AuthSession;
const failure = (status: number, code: string) => new ApiFailure(status, { code, category: status === 0 ? 'transport' : 'conflict', message: code, retryPolicy: status === 0 ? 'retry_same_request' : 'never', traceId: 'test' });
const area = (): CanvasTaskArea => ({ areaId: 'area', projectId: 'project', boardId: 'board', revision: 1, boardRevision: 1, title: 'Area', workflowRefs: [], discussionRefs: ['discussion'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' });

function storage(t: TestContext): Map<string, string> {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  return values;
}

/** A service fake: area saves echo, and `outcomes` decides each visual action in order. */
function service(api: ApiClient, outcomes: Array<'ok' | ApiFailure>) {
  const actions: CanvasVisualAction[] = [];
  let revision = 1;
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', name: 'Board', revision: 1, cards: [], annotations: [], updatedAt: '2026-09-21T00:00:00Z' } as T;
    if (operation === 'getWorkingSet') return { conversationId: 'discussion', revision: 4, routingMode: 'auto', entries: [], updatedAt: '2026-09-21T00:00:00Z' } as T;
    if (operation === 'updateCanvasTaskArea') { const { expectedRevision: _r, expectedBoardRevision: _b, ...fields } = options!.body as Record<string, unknown>; return { ...area(), ...fields, revision: ++revision, boardRevision: revision } as T; }
    if (operation === 'submitCanvasVisualAction') {
      actions.push(structuredClone(options!.body as CanvasVisualAction));
      const outcome = outcomes.shift() ?? 'ok';
      if (outcome !== 'ok') throw outcome;
      return { area: { ...area(), revision: ++revision, runRefs: ['run'] }, receipt: { runId: 'run', conversationId: 'discussion', phase: 'accepted', outcome: null, acceptedAt: '2026-09-21T00:00:00Z', revision: 0, eventCursor: 0 } } as T;
    }
    throw Error('unexpected ' + operation);
  };
  return actions;
}

function controllerFor(principalId: string, outcomes: Array<'ok' | ApiFailure>) {
  const api = new ApiClient(); api.session = session(principalId);
  const actions = service(api, outcomes);
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [area()]; controller.selectArea('area');
  return { controller, actions };
}

test('a visual action whose response was lost is resent with the same identity, also after reload, and only for the same account', async t => {
  const values = storage(t);
  const first = controllerFor('owner', [failure(0, 'network_unavailable')]);
  await assert.rejects(first.controller.submit('Revise the facade'));
  assert.equal(first.actions.length, 1);
  const stored = [...values.entries()].find(([key]) => key === 'aimo.canvas.action.owner.project');
  assert.ok(stored, 'the unsettled action is kept for recovery');
  assert.deepEqual(JSON.parse(stored[1]).action, first.actions[0]);
  // Another account on the same browser never sees or replays the owner's pending action.
  const other = controllerFor('guest', []);
  await other.controller.submit('Something else');
  assert.equal(other.actions.length, 1); assert.notEqual(other.actions[0]!.clientRequestId, first.actions[0]!.clientRequestId);
  assert.equal(other.actions[0]!.intent.intent, 'Something else');
  // After reload the same account's identical submit replays the original request instead of creating a new one.
  const reloaded = controllerFor('owner', []);
  await reloaded.controller.submit('Revise the facade');
  assert.equal(reloaded.actions.length, 1);
  assert.deepEqual(reloaded.actions[0], first.actions[0]);
  assert.equal(values.has('aimo.canvas.action.owner.project'), false, 'a settled action is forgotten');
});

test('a refused visual action is dropped, while an identity conflict keeps the original request for inspection', async t => {
  storage(t);
  const refused = controllerFor('owner', [failure(409, 'canvas_area_stale')]);
  await assert.rejects(refused.controller.submit('Revise'), /canvas_area_stale/);
  await refused.controller.submit('Revise');
  assert.equal(refused.actions.length, 2);
  assert.notEqual(refused.actions[1]!.clientRequestId, refused.actions[0]!.clientRequestId, 'a refused request is never replayed as if it might have been accepted');
  const conflicted = controllerFor('owner', [failure(409, 'canvas_request_conflict')]);
  await assert.rejects(conflicted.controller.submit('Revise'), /canvas_request_conflict/);
  await conflicted.controller.submit('Revise');
  assert.equal(conflicted.actions.length, 2);
  assert.deepEqual(conflicted.actions[1], conflicted.actions[0]);
});

test('a visual action freezes the area and scope revisions it was drafted against', async t => {
  storage(t);
  const { controller, actions } = controllerFor('owner', []);
  await Promise.all([controller.submit('Revise'), controller.submit('Revise')]);
  assert.equal(actions.length, 1, 'a double submit sends one action');
  const action = actions[0]!;
  assert.equal(action.intent.clientRequestId, action.clientRequestId);
  assert.equal(action.conversationId, 'discussion');
  assert.equal(action.expectedWorkingSetRevision, 4);
  assert.equal(action.expectedAreaRevision, 2, 'the draft save precedes the action and its revision is the one submitted');
});

test('resume clicks share one request per run revision; a new revision may resume again', async t => {
  storage(t);
  const api = new ApiClient(); api.session = session('owner');
  const bodies: Array<{ resumeRequestId: string; expectedRunRevision: number }> = [];
  let release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'resumeRun') { bodies.push(options!.body as never); await pending; return { runId: 'run' } as T; }
    if (operation === 'getRun') throw Error('offline');
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  const run = { runId: 'run', revision: 3 } as Run;
  const first = controller.resume(run), replay = controller.resume(run);
  assert.equal(bodies.length, 1);
  release(); await Promise.all([first, replay]);
  await controller.resume({ ...run, revision: 4 });
  assert.deepEqual(bodies.map(body => body.expectedRunRevision), [3, 4]);
  assert.notEqual(bodies[0]!.resumeRequestId, bodies[1]!.resumeRequestId);
});

test('a recovered parameter-run identity only retries its own frozen input', async t => {
  const values = storage(t);
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId: '22222222-2222-4222-8222-222222222222' };
  const requestId = crypto.randomUUID(), ref = { artifactId: 'program', version: 1 };
  const frozen: CanvasVisualAction = { clientRequestId: requestId, conversationId: 'discussion', expectedAreaRevision: 1, expectedWorkingSetRevision: 4, intent: { clientRequestId: requestId, intent: '运行参数程序：Tower', boardId: 'board', expectedBoardRevision: 1, inputArtifactRefs: [ref], selectionRefs: [], annotations: [], selectedTarget: target, programArtifactRef: ref } };
  values.set('aimo.canvas.action.owner.project.programs', JSON.stringify([{ identity: canonicalJson({ areaId: 'area', ref, target }), areaId: 'area', action: frozen }]));
  const { controller, actions } = controllerFor('owner', []);
  assert.deepEqual(controller.pendingParameterPrograms('area').map(value => value.requestId), [requestId]);
  const program = {} as never;
  await assert.rejects(controller.submitParameterProgram('area', { artifactId: 'program', version: 2 } as never, program, target, requestId), /参数运行身份已用于其他引用/);
  await assert.rejects(controller.submitParameterProgram('other-area', { artifactId: 'program', version: 1 } as never, program, target, requestId), /参数运行身份已用于其他引用/);
  assert.equal(actions.length, 0);
  await controller.submitParameterProgram('area', { artifactId: 'program', version: 1 } as never, program, target, requestId);
  assert.deepEqual(actions, [frozen]);
  assert.deepEqual(controller.pendingParameterPrograms('area'), []);
});
