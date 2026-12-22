// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession, CanvasPlacement, CanvasTaskArea, CanvasVisualAction, Run } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { freezeRunIntent } from '../src/board-model.js';
import { DesignCanvasController, withLiveTaskInput } from '../src/design-canvas/controller.js';

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });

const place = (placementId: string, kind: CanvasPlacement['resourceRef']['kind'], resourceId: string): CanvasPlacement => ({ placementId, resourceRef: { kind, resourceId }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false });
const run = (runId: string, conversationId: string) => ({ runId, conversationId, phase: 'terminal', outcome: 'succeeded', frozenInput: { intent: runId } }) as unknown as Run;

function fixture() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'a' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area: CanvasTaskArea = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['main', 'side'], runRefs: ['r1', 'r2'], adoptedRefs: [], placements: [place('card-1', 'task', 'r1'), place('card-2', 'task', 'r2'), place('image', 'artifact', 'art')], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-28T00:00:00Z', updatedAt: '2026-09-28T00:00:00Z' };
  const submitted: CanvasVisualAction[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown; params?: Record<string, string> }) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [] } as T;
    if (operation === 'updateCanvasTaskArea') { const { expectedRevision: _r, expectedBoardRevision: _b, ...fields } = options!.body as Record<string, unknown>; area = { ...area, ...fields, revision: area.revision + 1 } as CanvasTaskArea; return area as T; }
    if (operation === 'getWorkingSet') return { revision: 4 } as T;
    if (operation === 'submitCanvasVisualAction') {
      submitted.push(options!.body as CanvasVisualAction);
      const { taskInput: _consumed, ...draft } = area.draft; area = { ...area, draft, revision: area.revision + 1 };
      return { area, receipt: { runId: 'r3', conversationId: 'branch' } } as T;
    }
    if (operation === 'getRun') { const id = options?.params?.id ?? 'r3'; return run(id, id === 'r1' ? 'side' : id === 'r2' ? 'main' : 'branch') as T; }
    return { areas: [area], artifacts: [], resources: [], relations: [], runs: [], conversations: [] } as T;
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [structuredClone(area)]; controller.state.runs = [run('r1', 'side'), run('r2', 'main')]; controller.selectArea('area');
  return { controller, submitted, draft: () => controller.state.areas[0]!.draft };
}

test('a task card becomes the single task input and later choices replace it', async () => {
  const f = fixture();
  await f.controller.reference('card-1');
  assert.deepEqual(f.draft().taskInput, { runId: 'r1', placementId: 'card-1' });
  assert.deepEqual(f.draft().references, [], 'a task never enters the artifact references');
  await f.controller.referenceTask('card-2');
  assert.deepEqual(f.draft().taskInput, { runId: 'r2', placementId: 'card-2' });
  await assert.rejects(f.controller.referenceTask('image'), /任务卡片/);
  await f.controller.unreference('card-1');
  assert.deepEqual(f.draft().taskInput, { runId: 'r2', placementId: 'card-2' }, 'removing another card keeps the task input');
  await f.controller.unreference('card-2');
  assert.equal(f.draft().taskInput, undefined);
  await f.controller.referenceTask('card-1'); await f.controller.unreferenceTask();
  assert.equal(f.draft().taskInput, undefined);
});

test('property: the task input is always the latest chosen task card or empty', async () => {
  const f = fixture(); let seed = 5, expected: string | undefined;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let step = 0; step < 60; step++) {
    const roll = random(), card = random() < .5 ? 'card-1' : 'card-2';
    if (roll < .5) { await f.controller.referenceTask(card); expected = card; }
    else if (roll < .7) { await f.controller.unreferenceTask(); expected = undefined; }
    else if (roll < .9) { await f.controller.unreference(card); if (expected === card) expected = undefined; }
    else await f.controller.unreference('image');
    assert.equal(f.draft().taskInput?.placementId, expected);
  }
});

test('submitting with a task input addresses the task conversation and freezes it as the ancestor', async () => {
  const f = fixture();
  await f.controller.referenceTask('card-1');
  await f.controller.submit('Make it taller');
  const action = f.submitted[0]!;
  assert.equal(action.conversationId, 'side', 'the chosen task addresses its own conversation, not the first discussion');
  assert.equal(action.intent.previousRunId, 'r1');
  assert.equal(f.draft().taskInput, undefined, 'the accepted area no longer carries the consumed input');
  await f.controller.submit('Next step');
  assert.equal(f.submitted[1]!.conversationId, 'main', 'without a task input the first discussion is used');
  assert.equal(f.submitted[1]!.intent.previousRunId, 'r2');
});

test('a task input whose card left the area is dropped when the area is saved', () => {
  const area = { placements: [place('card-1', 'task', 'r1')], draft: { intent: '', references: [], taskInput: { runId: 'r1', placementId: 'card-1' } } } as unknown as CanvasTaskArea;
  assert.equal(withLiveTaskInput(area), area);
  assert.equal(withLiveTaskInput({ ...area, placements: [] }).draft.taskInput, undefined);
  assert.equal(withLiveTaskInput({ ...area, placements: [place('card-1', 'task', 'other')] }).draft.taskInput, undefined);
  const board = { boardId: 'board', revision: 2, cards: [], annotations: [] } as never;
  assert.equal(freezeRunIntent({ clientRequestId: 'c', intent: 'x', board, selectedCardIds: new Set(), preference: 'auto', previousRunId: 'r1' }).previousRunId, 'r1');
  assert.equal('previousRunId' in freezeRunIntent({ clientRequestId: 'c', intent: 'x', board, selectedCardIds: new Set(), preference: 'auto' }), false);
});

test('explicit design check/delivery scope is frozen in submission; ordinary modeling adds no scope', async t => {
  const f = fixture(); t.after(() => f.controller.dispose());
  await f.controller.submit('Check FAR', { designVerification: { mode: 'study', directionId: 'courtyard', criterionIds: ['far'] } });
  assert.deepEqual(f.submitted[0]!.intent.designVerification, { mode: 'study', directionId: 'courtyard', criterionIds: ['far'] });
  await f.controller.submit('Deliver this design', { designVerification: { mode: 'delivery' } });
  assert.deepEqual(f.submitted[1]!.intent.designVerification, { mode: 'delivery' });
  await f.controller.submit('Move the wall');
  assert.equal(f.submitted[2]!.intent.designVerification, undefined);
});

test('execution scope persists in draft and freezes with submission independently of later choices', async t => {
  const f = fixture(); t.after(() => f.controller.dispose());
  const scope = { location: 'connector' as const, deviceId: 'device-a', workspaceId: 'workspace-a', grantRevision: 3, mcpServerIds: ['local-tools'] };
  await f.controller.edit('area', area => ({ ...area, draft: { ...area.draft, executionContext: scope } }));
  await f.controller.submit('Check this workspace', { designVerification: { mode: 'study', criterionIds: ['far'] } });
  const first = f.submitted[0]!;
  assert.deepEqual(first.intent.executionContext, scope);
  assert.deepEqual(first.intent.designVerification, { mode: 'study', criterionIds: ['far'] });
  assert.equal(first.expectedWorkingSetRevision, 4, 'existing exact target authority remains frozen alongside execution location');
  await f.controller.edit('area', area => ({ ...area, draft: { ...area.draft, executionContext: { location: 'cloud', mcpServerIds: ['cloud-tools'] } } }));
  assert.deepEqual(first.intent.executionContext, scope, 'later draft edits cannot mutate the accepted scope');
  await f.controller.submit('Use cloud');
  assert.deepEqual(f.submitted[1]!.intent.executionContext, { location: 'cloud', mcpServerIds: ['cloud-tools'] });
});

test('retry with frozen inputs preserves the original workspace, not current draft', async t => {
  const f = fixture(); t.after(() => f.controller.dispose());
  await f.controller.edit('area', area => ({ ...area, draft: { ...area.draft, executionContext: { location: 'cloud' } } }));
  const executionContext = { location: 'connector' as const, deviceId: 'original-device', workspaceId: 'original-folder', grantRevision: 1 };
  await f.controller.submit('Retry original input', { inputs: { references: [], executionContext } });
  assert.deepEqual(f.submitted[0]!.intent.executionContext, executionContext);
});

test('delivery profile defaults to long, persists for the next submission and freezes independently of later edits', async t => {
  const f = fixture(); t.after(() => f.controller.dispose());
  await f.controller.submit('Unclassified work');
  assert.equal(f.submitted[0]!.intent.deliveryProfile, 'long');
  await f.controller.edit('area', area => ({ ...area, draft: { ...area.draft, deliveryProfile: 'short' } }));
  assert.equal(f.draft().deliveryProfile, 'short');
  await f.controller.submit('Small check');
  assert.equal(f.submitted[1]!.intent.deliveryProfile, 'short');
  await f.controller.edit('area', area => ({ ...area, draft: { ...area.draft, deliveryProfile: 'long' } }));
  assert.equal(f.submitted[1]!.intent.deliveryProfile, 'short');
  await f.controller.submit('Retry small check', { inputs: { references: [], deliveryProfile: 'short' } });
  assert.equal(f.submitted[2]!.intent.deliveryProfile, 'short', 'recovery uses original inputs despite changed draft');
  await f.controller.submit('Next large work');
  assert.equal(f.submitted[3]!.intent.deliveryProfile, 'long');
});
