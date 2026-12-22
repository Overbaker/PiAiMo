// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts/web';
import { ANNOTATION_COLOR } from '../src/annotation-color.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Annotation, AuthSession, Board, BoardPatch, CanvasTaskArea } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { AnnotationConflict, AnnotationLimit, annotationOperations, historyFor, MARK_LIMIT_MESSAGE, stepCanvasHistory, type AnnotationEdit } from '../src/design-canvas/canvas-history.js';
import { editMark, MarkSavedNotInput, removeMark } from '../src/design-canvas/annotation-edits.js';
import { pageMarks } from '../src/design-canvas/annotation-layer.js';
import { freezeRunIntent } from '../src/board-model.js';

const session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
const area: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-10-06T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z',
  placements: [{ placementId: 'card', resourceRef: { kind: 'artifact', resourceId: 'elevation', version: 2, pageId: 'page-1' }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false }] };

/** A board service: patches apply at the current revision; `meddle` lets another editor change the board first. */
function harness() {
  let board: Board = { boardId: 'board', projectId: 'project', name: 'B', revision: 0, cards: [], annotations: [], updatedAt: '2026-10-06T00:00:00Z' };
  const patches: BoardPatch[] = []; let areaState = structuredClone(area); let meddle: ((value: Board) => Board) | undefined;
  const api = new ApiClient(); api.session = session;
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'getBoard') return structuredClone(board) as T;
    if (operation === 'patchBoard') {
      const body = options!.body as BoardPatch; patches.push(structuredClone(body));
      if (meddle) { board = meddle(board); meddle = undefined; }
      if (body.expectedRevision !== board.revision) throw new ApiFailure(409, { code: 'board_revision_conflict', category: 'conflict', message: 'Board changed.' } as never);
      const annotations = [...board.annotations];
      for (const op of body.operations) {
        if (op.kind === 'upsert_annotation') { const index = annotations.findIndex(value => value.annotationId === op.annotation.annotationId); if (index >= 0) annotations.splice(index, 1); annotations.push(op.annotation); }
        if (op.kind === 'remove_annotation') { const index = annotations.findIndex(value => value.annotationId === op.annotationId); if (index >= 0) annotations.splice(index, 1); }
      }
      board = { ...board, annotations, revision: board.revision + 1 }; return structuredClone(board) as T;
    }
    if (operation === 'updateCanvasTaskArea') { areaState = { ...areaState, ...(options!.body as Partial<CanvasTaskArea>), revision: areaState.revision + 1 }; return structuredClone(areaState) as T; }
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [structuredClone(area)]; controller.selectArea('a');
  return { controller, patches, get board() { return board; }, set board(value: Board) { board = value; }, meddleNext(change: (value: Board) => Board) { meddle = change; } };
}

test('a mark is saved only with the user\'s text: cancelling or blank text sends no patch', async () => {
  const world = harness();
  await assert.rejects(world.controller.markReference('card', { x: .3, y: .4 }, '   '), /1–2000/);
  await assert.rejects(world.controller.markReferenceRegion('card', { x: .1, y: .1 }, { x: .6, y: .5 }, ''), /1–2000/);
  assert.equal(world.patches.length, 0); assert.equal(world.board.revision, 0);
  assert.equal(historyFor(world.controller).peek('a', 'undo'), undefined);
});

test('a drawn line or shape is saved as one outline with its text; points outside the page are refused', async () => {
  const world = harness();
  const arrow = [{ x: .1, y: .1 }, { x: .5, y: .5 }, { x: .45, y: .4 }, { x: .5, y: .5 }, { x: .4, y: .45 }];
  await assert.rejects(world.controller.markReferenceStroke('card', [{ x: .1, y: .1 }, { x: 1.2, y: .5 }], '箭头'), /范围内绘制/);
  await assert.rejects(world.controller.markReferenceStroke('card', arrow, ' '), /1–2000/);
  assert.equal(world.patches.length, 0);
  await world.controller.markReferenceStroke('card', arrow, ' 这里加门 ');
  const [mark] = world.board.annotations;
  assert.equal(mark?.kind, 'stroke'); assert.equal(mark?.text, '这里加门');
  if (mark?.kind === 'stroke') { assert.deepEqual(mark.points, arrow); assert.equal(mark.width, .01); }
  assert.deepEqual(world.controller.active?.draft.references.map(card => card.cardId), ['card'], 'the card became an input');
});

test('point and region marks store the entered text; a region is one closed outline with its text', async () => {
  const world = harness();
  await world.controller.markReference('card', { x: .3, y: .4 }, ' 窗洞改成落地窗 ');
  await world.controller.markReferenceRegion('card', { x: .6, y: .5 }, { x: .1, y: .1 }, '柱子加粗');
  const [point, region] = world.board.annotations;
  assert.deepEqual({ kind: point?.kind, text: point?.text, ref: point?.artifactRef, page: point?.pageId }, { kind: 'text', text: '窗洞改成落地窗', ref: { artifactId: 'elevation', version: 2 }, page: 'page-1' });
  assert.equal(region?.kind, 'stroke'); assert.equal(region?.text, '柱子加粗');
  if (region?.kind === 'stroke') { assert.equal(region.points.length, 5); assert.deepEqual(region.points[0], region.points[4]); assert.deepEqual(region.points[0], { x: .1, y: .1 }); }
  assert.ok(!JSON.stringify(world.board).includes('修改此处'));
  assert.equal(world.controller.state.board?.revision, 2, 'the saved board is published');
  assert.deepEqual(world.controller.active?.draft.references.map(card => card.cardId), ['card'], 'the card became an input');
  assert.equal(historyFor(world.controller).peek('a', 'undo')?.label, '添加标注');
});

test('create, edit and delete are each one undo step and redo restores the same identity and text', async () => {
  const world = harness(), { controller } = world;
  await controller.markReference('card', { x: .3, y: .4 }, '窗洞改成落地窗');
  const created = world.board.annotations[0]!;
  await stepCanvasHistory(controller, 'a', 'undo'); assert.deepEqual(world.board.annotations, []);
  await stepCanvasHistory(controller, 'a', 'redo'); assert.deepEqual(world.board.annotations, [created]);
  await editMark(controller, 'a', created, '改成凸窗');
  assert.equal(world.board.annotations[0]!.text, '改成凸窗');
  await stepCanvasHistory(controller, 'a', 'undo'); assert.equal(world.board.annotations[0]!.text, '窗洞改成落地窗');
  await stepCanvasHistory(controller, 'a', 'redo');
  await removeMark(controller, 'a', world.board.annotations[0]!); assert.deepEqual(world.board.annotations, []);
  await stepCanvasHistory(controller, 'a', 'undo'); assert.deepEqual(world.board.annotations, [{ ...created, text: '改成凸窗' }]);
  assert.ok(world.patches.every(patch => typeof patch.expectedRevision === 'number'));
});

test('a revision conflict re-reads the board and replays an unaffected step once', async () => {
  const world = harness(), { controller } = world;
  await controller.markReference('card', { x: .3, y: .4 }, '一');
  // Another editor adds an unrelated mark between the read and the patch.
  world.meddleNext(board => ({ ...board, revision: board.revision + 1, annotations: [...board.annotations, { ...board.annotations[0]!, annotationId: 'other', text: '别人的' }] }));
  await stepCanvasHistory(controller, 'a', 'undo');
  assert.deepEqual(world.board.annotations.map(value => value.annotationId), ['other']);
  assert.equal(historyFor(controller).peek('a', 'redo')?.label, '添加标注');
});

test('a step whose mark someone else changed is reported and dropped, never overwriting their change', async () => {
  const world = harness(), { controller } = world;
  await controller.markReference('card', { x: .3, y: .4 }, '我的文字');
  world.board = { ...world.board, revision: world.board.revision + 1, annotations: [{ ...world.board.annotations[0]!, text: '对方改过' }] };
  const before = world.patches.length;
  await assert.rejects(stepCanvasHistory(controller, 'a', 'undo'), (error: unknown) => error instanceof AnnotationConflict && /未覆盖/.test(error.message));
  assert.equal(world.patches.length, before, 'nothing was sent');
  assert.equal(world.board.annotations[0]!.text, '对方改过');
  assert.equal(historyFor(controller).peek('a', 'undo'), undefined, 'the conflicting step is gone');
  assert.equal(historyFor(controller).busy, false);
});

test('annotation operations replay either direction only against the expected state', () => {
  const mark = { annotationId: 'm', artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#b95736', kind: 'text', position: { x: 0, y: 0 }, text: 'a' } as Annotation; // color-literal-ok: test data
  const edit: AnnotationEdit = { kind: 'annotations', changes: [{ annotationId: 'm', before: mark, after: { ...mark, text: 'b' } as Annotation }] };
  assert.deepEqual(annotationOperations([{ ...mark, text: 'b' } as Annotation], edit, 'undo'), [{ kind: 'upsert_annotation', annotation: mark }]);
  assert.equal(annotationOperations([mark], edit, 'undo'), undefined);
  assert.deepEqual(annotationOperations([], { kind: 'annotations', changes: [{ annotationId: 'm', before: mark }] }, 'undo'), [{ kind: 'upsert_annotation', annotation: mark }]);
  assert.deepEqual(annotationOperations([mark], { kind: 'annotations', changes: [{ annotationId: 'm', before: mark }] }, 'redo'), [{ kind: 'remove_annotation', annotationId: 'm' }]);
});

/** Fails the next call of one API operation; `after` lets it reach the service first (a lost response). */
function failNext(world: ReturnType<typeof harness>, operation: string, after = false) {
  const request = world.controller.api.request.bind(world.controller.api); let armed = true;
  world.controller.api.request = (async (name: string, options?: unknown) => {
    if (name !== operation || !armed) return request(name as never, options as never);
    armed = false; if (after) await request(name as never, options as never);
    throw new Error('网络中断');
  }) as typeof request;
}
const creation = (pageId = 'page-1') => ({ annotationId: 'mark:00000000zz:fixed', target: { artifactRef: { artifactId: 'elevation', version: 2 }, pageId } });

test('a mark saved but not made an input says so, and the retry only attaches the card under the same identity', async () => {
  const world = harness(), { controller } = world;
  failNext(world, 'updateCanvasTaskArea');
  await assert.rejects(controller.markReference('card', { x: .3, y: .4 }, '窗洞', 'a', creation()), (error: unknown) => error instanceof MarkSavedNotInput && /标注已保存，但卡片未能作为引用/.test(error.message));
  assert.deepEqual(world.board.annotations.map(value => value.annotationId), ['mark:00000000zz:fixed']);
  const patches = world.patches.length;
  await controller.markReference('card', { x: .3, y: .4 }, '窗洞', 'a', creation());
  assert.equal(world.patches.length, patches, 'the retry writes no second mark');
  assert.deepEqual(world.board.annotations.map(value => value.annotationId), ['mark:00000000zz:fixed']);
  assert.deepEqual(controller.active?.draft.references.map(card => [card.cardId, card.pageId]), [['card', 'page-1']]);
  await stepCanvasHistory(controller, 'a', 'undo'); assert.deepEqual(world.board.annotations, [], 'one undo step');
  assert.equal(historyFor(controller).peek('a', 'undo'), undefined);
});

test('a save whose response was lost is found on the board by its identity, not written twice', async () => {
  const world = harness(), { controller } = world;
  failNext(world, 'patchBoard', true);
  await assert.rejects(controller.markReferenceRegion('card', { x: .1, y: .1 }, { x: .6, y: .5 }, '柱子', 'a', creation()), /网络中断/);
  assert.equal(world.board.annotations.length, 1, 'the service did save it');
  await controller.markReferenceRegion('card', { x: .1, y: .1 }, { x: .6, y: .5 }, '柱子', 'a', creation());
  assert.equal(world.board.annotations.length, 1);
  assert.deepEqual(controller.active?.draft.references.map(card => card.cardId), ['card']);
  assert.equal(historyFor(controller).peek('a', 'undo')?.label, '添加标注');
});

test('a mark drawn on page 1 stays on page 1 and is not attached when the card shows another page by then', async () => {
  const world = harness(), { controller } = world;
  controller.state.areas = [{ ...controller.state.areas[0]!, placements: [{ ...controller.state.areas[0]!.placements[0]!, resourceRef: { kind: 'artifact', resourceId: 'elevation', version: 2, pageId: 'page-2' } }] }];
  await assert.rejects(controller.markReference('card', { x: .3, y: .4 }, '这一页', 'a', creation('page-1')), /标注已保存[\s\S]*其他页/);
  assert.deepEqual(world.board.annotations.map(value => value.pageId), ['page-1']);
  assert.deepEqual(controller.active?.draft.references, [], 'page 2 is not made an input for a page-1 mark');
});

test('editing against a stale snapshot is refused truthfully and never overwrites the newer text', async () => {
  const world = harness(), { controller } = world;
  await controller.markReference('card', { x: .3, y: .4 }, '原文');
  const snapshot = structuredClone(world.board.annotations[0]!);
  world.board = { ...world.board, revision: world.board.revision + 1, annotations: [{ ...snapshot, text: '对方改过' } as Annotation] };
  await assert.rejects(editMark(controller, 'a', snapshot, '我的修改'), (error: unknown) => error instanceof AnnotationConflict && /编辑时已被其他编辑修改/.test(error.message));
  assert.equal(world.board.annotations[0]!.text, '对方改过');
  assert.equal(historyFor(controller).peek('a', 'undo')?.label, '添加标注', 'the refused edit is no undo step');
});

test('legacy marks keep their numbers through edit, delete and undo, and the run input numbers them the same way', async () => {
  const world = harness(), { controller } = world;
  const legacy = (id: string, text: string, pageId = 'page-1'): Annotation => ({ annotationId: id, artifactRef: { artifactId: 'elevation', version: 2 }, pageId, coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#b95736', kind: 'text', position: { x: .5, y: .5 }, text }); // color-literal-ok: test data
  world.board = { ...world.board, annotations: [legacy('z-first', '一'), legacy('other-page', '别页', 'page-2'), legacy('a-second', '二'), legacy('m-third', '三')] };
  const numbers = () => pageMarks(world.board.annotations, { artifactId: 'elevation', version: 2 }, 'page-1').map(value => value.text);
  await editMark(controller, 'a', world.board.annotations[0]!, '一（改）');
  assert.deepEqual(numbers(), ['一（改）', '二', '三'], 'an edited legacy mark keeps number 1');
  assert.ok(world.patches.at(-1)!.operations.every(operation => operation.kind !== 'upsert_annotation' || operation.annotation.pageId === 'page-1'), 'other pages are not re-written');
  await stepCanvasHistory(controller, 'a', 'undo'); assert.deepEqual(numbers(), ['一', '二', '三']);
  await removeMark(controller, 'a', world.board.annotations.find(value => value.annotationId === 'a-second')!);
  assert.deepEqual(numbers(), ['一', '三']);
  await stepCanvasHistory(controller, 'a', 'undo'); assert.deepEqual(numbers(), ['一', '二', '三'], 'a restored mark returns to its place');
  // The frozen run input lists one page's marks in the same order, which is how the prompt numbers them.
  const intent = freezeRunIntent({ clientRequestId: 'r', intent: '按标注修改', board: world.board, selectedCardIds: new Set(), referenceCards: [{ cardId: 'card', artifactRef: { artifactId: 'elevation', version: 2 }, pageId: 'page-1', position: { x: 0, y: 0 }, width: 1, height: 1, rotation: 0 }], preference: undefined });
  assert.deepEqual(intent.annotations.map(value => value.text), numbers());
});

test('a page too large to re-write in one patch refuses the edit and the undo visibly instead of renumbering its marks', async () => {
  const world = harness(), { controller } = world;
  const legacy = (index: number): Annotation => ({ annotationId: `legacy-${String(index).padStart(3, '0')}`, artifactRef: { artifactId: 'elevation', version: 2 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#b95736', kind: 'text', position: { x: .5, y: .5 }, text: `第 ${index + 1} 处` }); // color-literal-ok: test data
  world.board = { ...world.board, annotations: Array.from({ length: 257 }, (_, index) => legacy(index)) };
  const order = () => pageMarks(world.board.annotations, { artifactId: 'elevation', version: 2 }, 'page-1').map(value => value.annotationId);
  const before = order(), patches = world.patches.length;
  // Editing mark 1 would re-write it and the 256 marks after it: 257 operations.
  await assert.rejects(editMark(controller, 'a', world.board.annotations[0]!, '改'), (error: unknown) => error instanceof AnnotationLimit && error.message === MARK_LIMIT_MESSAGE);
  assert.equal(world.patches.length, patches, 'nothing is sent'); assert.deepEqual(order(), before); assert.equal(world.board.annotations[0]!.text, '第 1 处');
  assert.equal(historyFor(controller).peek('a', 'undo'), undefined, 'a refused edit is no undo step');
  // Deleting is one operation; restoring it before its 256 followers is not, so the undo is refused and kept.
  await removeMark(controller, 'a', world.board.annotations[0]!);
  await assert.rejects(stepCanvasHistory(controller, 'a', 'undo'), (error: unknown) => error instanceof AnnotationLimit && /本页标注过多（超过 255 处）/.test(error.message));
  assert.equal(world.board.annotations.length, 256, 'not restored at the end with a new number');
  assert.equal(historyFor(controller).peek('a', 'undo')?.label, '删除标注', 'the step stays to retry'); assert.equal(historyFor(controller).busy, false);
  // Once another mark is deleted the page fits again, and the undo puts mark 1 back first.
  world.board = { ...world.board, revision: world.board.revision + 1, annotations: world.board.annotations.filter(value => value.annotationId !== 'legacy-256') };
  await stepCanvasHistory(controller, 'a', 'undo');
  assert.deepEqual(order(), before.slice(0, 256));
});


test('AI annotation deletion and undo use the same board operations and preserve receipt authorship', async () => {
  const world = harness();
  const mark: Annotation = { annotationId: 'agent-mark', artifactRef: { artifactId: 'elevation', version: 2 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: ANNOTATION_COLOR, kind: 'text', position: { x: .2, y: .4 }, text: 'Check the corner' };
  world.board = { ...world.board, annotations: [mark] }; world.controller.acceptBoard(world.board);
  world.controller.acceptConversation({ conversationId: 'c', projectId: 'project', eventCursor: 1, messages: [{ messageId: 'auth', runId: 'r', role: 'tool', text: JSON.stringify({ boardId: 'board', annotationIds: ['agent-mark'], author: { kind: 'agent', runId: 'r', toolCallId: 'call' } }), artifactRefs: [mark.artifactRef], createdAt: '2026-10-14T00:00:00Z', tool: { name: 'aimo_annotation', status: 'succeeded', toolCallId: 'call' } }] } as any);
  assert.equal(world.controller.annotationAuthor(mark), 'agent');
  await removeMark(world.controller, 'a', mark); assert.deepEqual(world.board.annotations, []);
  assert.equal(world.patches.at(-1)!.operations[0]!.kind, 'remove_annotation');
  await stepCanvasHistory(world.controller, 'a', 'undo'); assert.deepEqual(world.board.annotations, [mark]);
  assert.equal(world.patches.at(-1)!.operations[0]!.kind, 'upsert_annotation'); assert.equal(world.controller.annotationAuthor(world.board.annotations[0]!), 'agent');
  assert.equal('author' in world.board.annotations[0]!, false, 'author provenance never widens the wire annotation');
  for (const patch of world.patches) assertContract('BoardPatch', patch);
  world.controller.dispose();
});

test('captured objects freeze on geometry creation; excluding one and editing text preserves the snapshot', async () => {
  const { readFileSync } = await import('node:fs');
  const { savePendingMark } = await import('../src/design-canvas/annotation-edits.js');
  const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8'));
  const world = harness(), controller = world.controller;
  controller.state.artifacts = [{ artifactId: 'record', version: 1, availability: 'available', mediaType: 'application/vnd.aimo.view-capture+json', parentRefs: [{ artifactId: 'elevation', version: 2 }], createdAt: '2026-10-16T00:00:00Z' } as never];
  let reads = 0; controller.loadCaptureRecord = async () => { reads++; return record; };
  await controller.markReferenceRegion('card', { x: .09, y: .19 }, { x: .51, y: .81 }, 'Both columns');
  assert.deepEqual(world.board.annotations[0]!.objectRefs?.map(object => object.id), record.selection.objects.slice(0, 2).map((object: { id: string }) => object.id));
  const creation = { annotationId: 'excluded', target: { artifactRef: { artifactId: 'elevation', version: 2 }, pageId: 'page-1' } };
  await savePendingMark(controller, 'card', { kind: 'region', first: { x: .09, y: .19 }, second: { x: .51, y: .81 }, objectRefs: [world.board.annotations[0]!.objectRefs![0]!] }, 'One column', 'a', creation);
  const mark = world.board.annotations.find(value => value.annotationId === 'excluded')!;
  assert.equal(mark.objectRefs?.length, 1);
  await editMark(controller, 'a', mark, 'New text');
  assert.deepEqual(world.board.annotations.find(value => value.annotationId === 'excluded')!.objectRefs, mark.objectRefs);
  assert.equal(reads, 1, 'explicit exclusions and text edits never resolve the record again');
});
