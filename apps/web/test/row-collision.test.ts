// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { Artifact, CanvasPlacement, CanvasTaskArea, Message, Run } from '@aimo/contracts/web';
import { assertNoOverlap, clearSpotInView, overlappingPairs, placeRow, rowRevealPan, type RowItem } from '../src/design-canvas/row-layout.js';
import { FOLD_STRIP, absoluteBoxes, localDraftObstacles, projectRows, type RowProjectionOptions } from '../src/design-canvas/layout.js';

const now = '2026-10-15T08:00:00Z';
const run = (runId: string, patch: Partial<Run> = {}): Run => ({ runId, conversationId: 'one', phase: 'terminal', outcome: 'succeeded', acceptedAt: now, revision: 0, eventCursor: 0,
  frozenInput: { clientRequestId: runId, intent: 'Make a facade', boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
  frozenInputRefs: [], artifactRefs: [], executionSummaries: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, ...patch });
const card = (id: string, resourceId: string, kind: CanvasPlacement['resourceRef']['kind'], x = 0, y = 0, width = 340, height = 250): CanvasPlacement =>
  ({ placementId: id, resourceRef: { kind, resourceId, ...(kind === 'artifact' ? { version: 1 } : {}) }, position: { x, y }, width, height, collapsed: false, locked: false });
const area = (placements: CanvasPlacement[], runRefs: string[]): CanvasTaskArea => ({ areaId: 'a', projectId: 'p', boardId: 'b', title: 'A', revision: 0, boardRevision: 0, runRefs, workflowRefs: [], discussionRefs: ['one'], adoptedRefs: [], placements, viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: now, updatedAt: now });
const delivered = (...ids: string[]) => ({ deliverableRefs: ids.map(artifactId => ({ artifactId, version: 1 })) });
const fork = (sourceRunId: string, conversationId: string) => ({ conversationId, lineage: { mode: 'fork' as const, sourceRunId, sourceConversationId: 'one', boundaryEntryId: null } });
const compositionOf = (runId: string, primary: string[]): Message => ({ messageId: `composition:${runId}`, runId, role: 'tool', createdAt: now, artifactRefs: [],
  tool: { name: 'aimo_composition', status: 'succeeded', toolCallId: `composition:${runId}` }, text: JSON.stringify({ primary: primary.map(artifactId => ({ artifactId, version: 1 })), supporting: [], notes: [], compare: [] }) });

/** Every box the canvas shows: placements and slots that are not folded away, folded turns as their strip. */
function shownBoxes(value: CanvasTaskArea, runs: readonly Run[], options: RowProjectionOptions = {}): Array<RowItem & { parentId?: string }> {
  const projection = projectRows(value, runs, [], new Set(), options), hidden = options.hidden ?? new Set<string>();
  const stripTasks = new Set(projection.placements.filter(p => p.resourceRef.kind === 'task' && options.strips?.has(p.resourceRef.resourceId)).map(p => p.placementId));
  const boxes = absoluteBoxes(projection.placements, options.heights).map(box => stripTasks.has(box.id) ? { ...box, ...FOLD_STRIP } : box);
  return [...boxes.filter(box => !hidden.has(box.id) || stripTasks.has(box.id)),
    ...projection.slots.filter(slot => !hidden.has(slot.id)).map(slot => ({ id: slot.id, ...slot.position, width: slot.width, height: options.heights?.get(slot.id) ?? slot.height }))];
}
const positionsOf = (value: CanvasTaskArea, runs: readonly Run[], options: RowProjectionOptions = {}) => {
  const projection = projectRows(value, runs, [], new Set(), options);
  return new Map([...projection.placements.map(p => [p.placementId, p.position] as const), ...projection.slots.map(slot => [slot.id, slot.position] as const)]);
};

test('placeRow slides a continuation down and a branch right, past every obstacle it meets', () => {
  const row: RowItem[] = [{ id: 'task', x: 0, y: 0, width: 340, height: 250 }, { id: 'result', x: 370, y: 0, width: 750, height: 260 }];
  assert.deepEqual(placeRow(row, { x: 0, y: 0 }, [], 'continue').map(box => [box.x, box.y]), [[0, 0], [370, 0]]);
  const below = placeRow(row, { x: 0, y: 0 }, [{ x: 900, y: 100, width: 100, height: 100 }, { x: 0, y: 500, width: 340, height: 300 }], 'continue');
  assert.deepEqual(below[0], { id: 'task', x: 0, y: 860, width: 340, height: 250 }, 'below the first obstacle, then below the next one it lands on');
  const right = placeRow(row, { x: 0, y: 0 }, [{ x: 400, y: 0, width: 200, height: 50 }], 'fork');
  assert.equal(right[0]!.x, 400 + 200 + 30, 'past the result first, then the intent card clears it too');
  assert.deepEqual(overlappingPairs([...right, { id: 'o', x: 400, y: 0, width: 200, height: 50 }]), []);
});

test('assertNoOverlap ignores a group box and its cards but reports any other pair', () => {
  assertNoOverlap([{ id: 'group', x: 0, y: 0, width: 800, height: 400 }, { id: 'inside', x: 10, y: 10, width: 340, height: 250, parentId: 'group' }]);
  assert.throws(() => assertNoOverlap([{ id: 'a', x: 0, y: 0, width: 340, height: 250 }, { id: 'b', x: 300, y: 200, width: 340, height: 250 }]), /a × b/);
  assertNoOverlap([{ id: 'a', x: 0, y: 0, width: 340, height: 250 }, { id: 'b', x: 340, y: 0, width: 340, height: 250 }]);
});

test('RC1: a continuation after a branch stays clear of the branch and its results', () => {
  const runs = [run('r1', delivered('p1')), run('f', { ...fork('r1', 'two'), ...delivered('fa') }), run('r2', { continuationOfRunId: 'r1', ...delivered('x', 'y') })];
  const value = area([card('t1', 'r1', 'task'), card('c-p1', 'p1', 'artifact', 370, 0, 750, 260), card('tf', 'f', 'task', 1150, 0), card('c-fa', 'fa', 'artifact', 1520, 0, 360, 260),
    card('t2', 'r2', 'task', 0, 320), card('c-x', 'x', 'artifact', 370, 320, 360, 260), card('c-y', 'y', 'artifact', 760, 320, 360, 260)], ['r1', 'f', 'r2']);
  const heights = new Map([['c-fa', 700]]);
  assertNoOverlap(shownBoxes(value, runs, { heights }));
});

test('RC1: an upload under the source row pushes the continuation below it', () => {
  const runs = [run('r1', delivered('p1')), run('r2', { continuationOfRunId: 'r1' })];
  const value = area([card('t1', 'r1', 'task'), card('c-p1', 'p1', 'artifact', 370, 0, 750, 260), card('upload', 'u', 'artifact', 100, 330, 340, 380), card('t2', 'r2', 'task', 0, 320)], ['r1', 'r2']);
  const boxes = shownBoxes(value, runs);
  assertNoOverlap(boxes);
  assert.equal(boxes.find(box => box.id === 't2')!.y, 330 + 380 + 60);
});

test('RC4 and stability: the primary result arriving neither widens the row into a branch nor moves the branch', () => {
  const pending = [run('r1', { phase: 'running', outcome: null }), run('f', fork('r1', 'two'))];
  const before = area([card('t1', 'r1', 'task'), card('tf', 'f', 'task', 400, 0)], ['r1', 'f']);
  const branchBefore = positionsOf(before, pending).get('tf');
  const arrived = [run('r1', delivered('p1')), run('f', fork('r1', 'two'))];
  const after = area([card('t1', 'r1', 'task'), card('c-p1', 'p1', 'artifact', 370, 0, 340, 260), card('tf', 'f', 'task', 400, 0)], ['r1', 'f']);
  const options = { messagesFor: (value: Run) => value.runId === 'r1' ? [compositionOf('r1', ['p1'])] : [] };
  assert.deepEqual(positionsOf(after, arrived, options).get('tf'), branchBefore);
  assertNoOverlap(shownBoxes(after, arrived, options));
  assertNoOverlap(shownBoxes(before, pending));
});

test('RC3: a folded row lets later rows move up, but never onto a card that stays', () => {
  const runs = [run('r1', delivered('p1')), run('r2', { continuationOfRunId: 'r1', ...delivered('p2') }), run('r3', { continuationOfRunId: 'r2' })];
  const value = area([card('t1', 'r1', 'task'), card('c-p1', 'p1', 'artifact', 370, 0, 360, 260), card('t2', 'r2', 'task', 0, 320), card('c-p2', 'p2', 'artifact', 370, 320, 360, 700),
    card('free', 'free', 'artifact', 0, 420, 340, 250), card('t3', 'r3', 'task', 0, 1100)], ['r1', 'r2', 'r3']);
  const options: RowProjectionOptions = { strips: new Set(['r2']), hidden: new Set(['t2', 'c-p2', 'row-slot:r2:0']) };
  const boxes = shownBoxes(value, runs, options);
  assertNoOverlap(boxes);
  // The strip itself would sit on the free card, so it moves below it; the next turn follows the strip.
  const t3 = boxes.find(box => box.id === 't3')!, strip = boxes.find(box => box.id === 't2')!;
  assert.equal(strip.height, FOLD_STRIP.height); assert.ok(t3.y < 1100, 'the folded row gives its room back');
});

test('turns merged into an attention strip take no room; the next turn follows the strip', () => {
  const runs = [run('r1'), run('r2', { continuationOfRunId: 'r1' }), run('r3', { continuationOfRunId: 'r2' })];
  const value = area([card('t1', 'r1', 'task'), card('t2', 'r2', 'task', 0, 400), card('t3', 'r3', 'task', 0, 800)], ['r1', 'r2', 'r3']);
  const hidden = new Set(['t1', 't2', 'row-slot:r1:0', 'row-slot:r2:0']);
  const positions = positionsOf(value, runs, { strips: new Set(['r1']), merged: new Map([['r2', 'r1']]), hidden });
  assert.deepEqual(positions.get('t2'), positions.get('t1'));
  assert.deepEqual(positions.get('t3'), { x: 0, y: FOLD_STRIP.height + 60 });
});

test('a hand-placed intent card keeps its place and its results slide right past what they meet', () => {
  const runs = [run('r1', delivered('p1'))];
  const value = area([card('t1', 'r1', 'task', 0, 0), card('c-p1', 'p1', 'artifact', 0, 900, 360, 260), card('free', 'free', 'artifact', 500, 0)], ['r1']);
  const projection = projectRows(value, runs, [], new Set(['t1']));
  assert.deepEqual(projection.placements.find(p => p.placementId === 't1')!.position, { x: 0, y: 0 });
  assertNoOverlap(absoluteBoxes(projection.placements));
});

test('free cards and local drafts are obstacles; a new turn without a position avoids them', () => {
  const runs = [run('r1'), run('r2', { conversationId: 'two' })];
  const value = area([card('t1', 'r1', 'task'), card('t2', 'r2', 'task', 0, 0)], ['r1', 'r2']);
  const extra = [{ x: 0, y: 0, width: 340, height: 250 }];
  const projection = projectRows(value, runs, [], new Set(), { extra });
  const boxes = [...absoluteBoxes(projection.placements), ...projection.slots.map(slot => ({ id: slot.id, ...slot.position, width: slot.width, height: slot.height })), { id: 'draft', ...extra[0]! }];
  assertNoOverlap(boxes);
});

/** Random turn sequences: continuations, branches, new threads, parallel threads, results, heights, free cards, folds. */
const scenario = fc.record({
  turns: fc.array(fc.record({ kind: fc.constantFrom('continue', 'fork', 'thread', 'implicit'), source: fc.nat(), results: fc.nat({ max: 3 }), primary: fc.boolean(), height: fc.integer({ min: 140, max: 900 }), resultHeight: fc.integer({ min: 140, max: 520 }), folded: fc.boolean(), seedX: fc.integer({ min: -400, max: 2000 }), seedY: fc.integer({ min: -400, max: 2000 }) }), { minLength: 1, maxLength: 7 }),
  free: fc.array(fc.record({ x: fc.integer({ min: -500, max: 3000 }), y: fc.integer({ min: -500, max: 3000 }), width: fc.integer({ min: 120, max: 800 }), height: fc.integer({ min: 120, max: 600 }) }), { maxLength: 5 }),
});

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;
function build(value: Scenario, count = value.turns.length) {
  const runs: Run[] = [], placements: CanvasPlacement[] = [], heights = new Map<string, number>(), messages = new Map<string, Message[]>(), strips = new Set<string>(), hidden = new Set<string>();
  // Free cards that do not overlap each other (the projection cannot move them).
  const free: CanvasPlacement[] = [];
  for (const [index, box] of value.free.entries()) {
    const candidate = card(`free-${index}`, `free-${index}`, 'artifact', box.x, box.y, box.width, box.height);
    if (!overlappingPairs([...absoluteBoxes(free), ...absoluteBoxes([candidate])]).length) free.push(candidate);
  }
  for (const [index, turn] of value.turns.slice(0, count).entries()) {
    const runId = `r${index}`, source = index ? `r${turn.source % index}` : undefined, results = Array.from({ length: turn.results }, (_, n) => `${runId}-a${n}`);
    const lineage = !source || turn.kind === 'thread' ? { conversationId: `thread-${index}` } : turn.kind === 'fork' ? fork(source, `fork-${index}`)
      : turn.kind === 'continue' ? { conversationId: runs.find(r => r.runId === source)!.conversationId, continuationOfRunId: source } : { conversationId: runs.at(-1)!.conversationId };
    runs.push(run(runId, { ...lineage, ...delivered(...results) }));
    placements.push(card(`t-${runId}`, runId, 'task', turn.seedX, turn.seedY));
    heights.set(`t-${runId}`, turn.height);
    for (const [n, result] of results.entries()) { placements.push(card(`c-${result}`, result, 'artifact', turn.seedX + 370 + n * 390, turn.seedY, 360, 260)); heights.set(`c-${result}`, turn.resultHeight); }
    heights.set(`row-slot:${runId}:0`, turn.resultHeight);
    if (turn.primary && results[0]) messages.set(runId, [compositionOf(runId, [results[0]])]);
    if (turn.folded) { strips.add(runId); for (const id of [`t-${runId}`, ...results.map(result => `c-${result}`), `row-slot:${runId}:0`]) hidden.add(id); }
  }
  const options: RowProjectionOptions = { heights, strips, hidden, messagesFor: r => messages.get(r.runId) ?? [] };
  return { area: area([...placements, ...free], runs.map(r => r.runId)), runs, options };
}

test('property: no two shown cards overlap after any sequence of turns, folds and free cards', () => {
  fc.assert(fc.property(scenario, value => {
    const { area: built, runs, options } = build(value);
    assertNoOverlap(shownBoxes(built, runs, options));
  }), { seed: 1015, numRuns: 300 });
});

test('property: adding a turn never moves the cards of earlier turns', () => {
  fc.assert(fc.property(scenario, value => {
    if (value.turns.length < 2) return;
    const before = build(value, value.turns.length - 1), after = build(value);
    const old = positionsOf(before.area, before.runs, before.options), next = positionsOf(after.area, after.runs, after.options);
    for (const [id, position] of old) assert.deepEqual(next.get(id), position, id);
  }), { seed: 2026, numRuns: 300 });
});

test('a new row past the window edge is brought in sideways just far enough, never past its left edge', () => {
  assert.equal(rowRevealPan(100, 440, 1440), 0);
  assert.equal(rowRevealPan(1483, 1823, 1440), 1823 - (1440 - 24));
  assert.equal(rowRevealPan(1300, 3300, 1440), 1300 - 24, 'a card wider than the window keeps its left edge in view');
  assert.equal(rowRevealPan(-200, 140, 1440), -224);
  assert.equal(rowRevealPan(80, 420, 800, 392), -312, 'the selected card clears its properties panel');
  assert.equal(rowRevealPan(500, 1250, 800, 392), 108, 'a primary card wider than the clear region keeps its title accessible');
});

test('folding or unfolding earlier turns never moves a branch sideways (a fold only shrinks height)', () => {
  const runs = [run('r1'), run('r2', { continuationOfRunId: 'r1' }), run('f', fork('r1', 'two'))];
  const value = area([card('t1', 'r1', 'task'), card('t2', 'r2', 'task', 0, 320), card('tf', 'f', 'task', 600, 0)], ['r1', 'r2', 'f']);
  const open = positionsOf(value, runs).get('tf');
  const folded = positionsOf(value, runs, { strips: new Set(['r1']), merged: new Map([['r2', 'r1']]), hidden: new Set(['t1', 't2', 'row-slot:r1:0', 'row-slot:r2:0']) }).get('tf');
  assert.equal(folded!.x, open!.x);
  assert.equal(open!.x, 340 + 30 + 750 + 30);
});

const deliveryOf = (runId: string, text: string): Message => ({ messageId: `delivery:${runId}`, runId, role: 'tool', createdAt: now, artifactRefs: [], text, tool: { name: 'aimo_delivery', status: 'succeeded', toolCallId: `delivery:${runId}` } });

test('review 1: an automatic row never avoids its own attached sketch, and later rows avoid it', () => {
  const runs = [run('r1'), run('r2', { continuationOfRunId: 'r1' })];
  const sketch = { ...card('sketch', 'sketch', 'artifact', 0, 50, 200, 50), parentPlacementId: 't1' }, tall = { ...card('tall', 'tall', 'artifact', 20, 200, 200, 400), parentPlacementId: 't1' };
  const value = area([card('t1', 'r1', 'task'), sketch, tall, card('t2', 'r2', 'task', 0, 320)], ['r1', 'r2']);
  const projection = projectRows(value, runs, [], new Set());
  assert.deepEqual(projection.placements.find(p => p.placementId === 't1')!.position, { x: 0, y: 0 }, 'the host is not pushed by its own sketch');
  assert.deepEqual(projection.placements.find(p => p.placementId === 'sketch')!.position, { x: 0, y: 50 }, 'attachments stay relative to the host');
  assert.equal(projection.placements.find(p => p.placementId === 't2')!.position.y, 200 + 400 + 60, 'the next turn clears the attachment');
});

test('review 4: with two expected results the second slot and a branch keep their columns when the primary arrives', () => {
  const declare = [deliveryOf('r1', 'expected: 2')];
  const before = projectRows(area([card('t1', 'r1', 'task'), card('tf', 'f', 'task', 400, 0)], ['r1', 'f']), [run('r1', { phase: 'running', outcome: null }), run('f', fork('r1', 'two'))], [], new Set(), { messagesFor: r => r.runId === 'r1' ? declare : [] });
  const after = projectRows(area([card('t1', 'r1', 'task'), card('c-p1', 'p1', 'artifact', 370, 0, 340, 260), card('tf', 'f', 'task', 400, 0)], ['r1', 'f']), [run('r1', { phase: 'running', outcome: null, ...delivered('p1') }), run('f', fork('r1', 'two'))], [], new Set(), { messagesFor: r => r.runId === 'r1' ? [...declare, compositionOf('r1', ['p1'])] : [] });
  const slot = (projection: typeof before) => projection.slots.find(value => value.id === 'row-slot:r1:1')!.position;
  assert.deepEqual(slot(after), slot(before));
  assert.equal(slot(before).x, 340 + 30 + 750 + 30);
  assert.deepEqual(after.placements.find(p => p.placementId === 'tf')!.position, before.placements.find(p => p.placementId === 'tf')!.position);
});

test('review 5: folding a hand-placed or locked row keeps its full width, so a branch does not move', () => {
  const runs = [run('r1'), run('f', fork('r1', 'two'))];
  const value = area([{ ...card('t1', 'r1', 'task'), locked: true }, card('tf', 'f', 'task', 600, 0)], ['r1', 'f']);
  const open = positionsOf(value, runs).get('tf'), folded = positionsOf(value, runs, { strips: new Set(['r1']), hidden: new Set(['t1', 'row-slot:r1:0']) }).get('tf');
  assert.deepEqual(folded, open);
  assert.equal(open!.x, 340 + 30 + 750 + 30);
});

test('review 6: local drafts folded away or inside a group box block nothing; partly owned ones still do', () => {
  const drafts = [{ draftId: 'hidden', position: { x: 0, y: 0 }, width: 340, height: 250 }, { draftId: 'grouped', position: { x: 10, y: 10 }, width: 340, height: 250 }, { draftId: 'shared', position: { x: 0, y: 400 }, width: 340, height: 250 }];
  assert.deepEqual(localDraftObstacles(drafts, id => id === 'local-grouped', new Set(['local-hidden'])), [{ x: 0, y: 400, width: 340, height: 250 }]);
});

test('a new card takes the first clear spot of the visible canvas in reading order, and says when nothing fits', () => {
  const view = { x: 1000, y: 2000, width: 1200, height: 700 }, size = { width: 340, height: 250 };
  assert.deepEqual(clearSpotInView(size, view, []), { x: 1000, y: 2000, inView: true }, 'the top left of the view');
  const occupied = { x: 900, y: 1900, width: 500, height: 400 };
  const beside = clearSpotInView(size, view, [occupied]);
  assert.deepEqual(beside, { x: 1430, y: 2000, inView: true }, 'beside the card at the top before going below it');
  const full = clearSpotInView(size, view, [{ x: 0, y: 0, width: 5000, height: 2800 }]);
  assert.equal(full.inView, false); assert.deepEqual({ x: full.x, y: full.y }, { x: 1000, y: 2800 + 60 }, 'just below, for the view to follow');
  assert.deepEqual(clearSpotInView(size, undefined, []), { x: 0, y: 0, inView: false });
});

test('a first result that is not the primary takes its own width: two supporting results sit side by side', () => {
  const runs = [run('r1', delivered('a', 'b'))];
  const value = area([card('t1', 'r1', 'task'), card('c-a', 'a', 'artifact', 0, 900, 360, 260), card('c-b', 'b', 'artifact', 0, 1300, 360, 260)], ['r1']);
  const placed = projectRows(value, runs, [], new Set()).placements;
  assert.equal(placed.find(p => p.placementId === 'c-a')!.position.x, 370);
  assert.equal(placed.find(p => p.placementId === 'c-b')!.position.x, 370 + 360 + 30);
});

test('a narrow view fills from the right, so two new cards sit side by side clear of the details panel', () => {
  const view = { x: 76, y: 96, width: 716, height: 336, rightToLeft: true }, size = { width: 340, height: 250 };
  const first = clearSpotInView(size, view, []);
  assert.deepEqual(first, { x: 76 + 716 - 340, y: 96, inView: true });
  const second = clearSpotInView(size, view, [{ ...first, ...size }]);
  assert.equal(second.inView, true); assert.equal(second.y, 96); assert.ok(second.x + 340 <= first.x);
});
