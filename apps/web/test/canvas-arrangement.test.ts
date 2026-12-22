// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorCopy } from '../src/design-canvas/error-copy.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession, CanvasTaskArea, CanvasVisualAction } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';

function fixture(t: TestContext) {
  const values = new Map<string, string>(), old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) } });
  t.after(() => old ? Object.defineProperty(globalThis, 'localStorage', old) : Reflect.deleteProperty(globalThis, 'localStorage'));
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'test' } as AuthSession;
  const c = new DesignCanvasController(api, 'p', 'b'); t.after(() => c.dispose());
  const area = { areaId: 'a', projectId: 'p', boardId: 'b', revision: 3, boardRevision: 0, title: 'Area', discussionRefs: ['one'], runRefs: [], adoptedRefs: [],
    placements: [{ placementId: 'card-a', resourceRef: { kind: 'group', resourceId: 'g' }, position: { x: 0, y: 0 }, width: 100, height: 100, collapsed: false, locked: false }],
    draft: { intent: 'Keep my unsent request', references: [{ cardId: 'unsent-reference', purpose: 'input' }] },
  } as CanvasTaskArea;
  c.state.areas = [area]; c.state.activeAreaId = 'a';
  c.refreshRuns = async () => {};
  const actions: CanvasVisualAction[] = []; let failure: Error | undefined;
  api.request = async <T>(operation: string, options?: any): Promise<T> => {
    if (operation === 'getBoard') return { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [], relations: [] } as T;
    if (operation === 'getWorkingSet') return { conversationId: 'one', revision: 2, entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') {
      actions.push(structuredClone(options.body));
      if (failure) { const error = failure; failure = undefined; throw error; }
      return { area: { ...structuredClone(area), revision: 4, runRefs: ['arrangement'], draft: { intent: '', references: [] } }, receipt: { runId: 'arrangement', conversationId: 'one' } } as T;
    }
    if (operation === 'getConversation') return { conversationId: 'one', projectId: 'p', eventCursor: 0, messages: [], runtime: 'durable-1' } as T;
    throw new Error(operation);
  };
  return { c, actions, values, fail: (error: Error) => { failure = error; } };
}

test('scoped arrangement submits only placement identities and preserves the unsent draft', async t => {
  const f = fixture(t), draft = structuredClone(f.c.active!.draft);
  await f.c.submitCanvasArrangement('a', 'Fold this group', ['card-a']);
  const action = f.actions[0]!;
  assert.deepEqual(action.command, { kind: 'canvas-arrangement', selectedPlacementIds: ['card-a'] });
  assert.deepEqual(action.intent.inputArtifactRefs, []);
  assert.deepEqual(action.intent.annotations, []);
  assert.deepEqual(action.intent.selectionRefs, []);
  assert.equal(action.intent.previousRunId, undefined);
  assert.deepEqual(f.c.active!.draft, draft);
  assert.equal(f.c.state.followedTurn, undefined);
});

test('uncertain arrangement submission retries the exact frozen command and refuses a different intent', async t => {
  const f = fixture(t); f.fail(new TypeError('response lost'));
  await assert.rejects(f.c.submitCanvasArrangement('a', 'Fold this group', ['card-a']));
  assert.ok([...f.values.values()].some(value => value.includes('canvas-arrangement')));
  await assert.rejects(f.c.submitCanvasArrangement('a', 'Remove this group', ['card-a']));
  assert.equal(f.actions.length, 1);
  f.c.state.areas[0] = { ...f.c.state.areas[0]!, revision: 9 };
  await f.c.submitCanvasArrangement('a', 'Fold this group', ['card-a']);
  assert.deepEqual(f.actions[1], f.actions[0]);
});

test('unavailable planner is a visible refusal and never causes an ordinary submission', async t => {
  const f = fixture(t), draft = structuredClone(f.c.active!.draft);
  f.fail(new ApiFailure(409, { code: 'canvas_planner_unavailable', message: 'Unavailable', category: 'conflict' } as never));
  await assert.rejects(f.c.submitCanvasArrangement('a', 'Fold this group', ['card-a']));
  assert.deepEqual(f.c.active!.draft, draft);
  assert.equal(f.actions.length, 1);
  await f.c.submitCanvasArrangement('a', 'Fold this group', ['card-a']);
  assert.notEqual(f.actions[1]!.clientRequestId, f.actions[0]!.clientRequestId);
});

test('scoped clarification explains the unchanged canvas without obscuring other errors', () => {
  assert.match(errorCopy('provider_failed', 'canvas_arrangement_needs_clarification:uncertain').line, /画布未调整|The canvas was not changed/);
  assert.match(errorCopy(undefined, 'another_failure').line, /another_failure/);
});
