// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawInk, fitsInk, INK_MAX_EXTENT, inkBounds, inkHost, inkName, inkOrigin, inkPosition, inkStroke, isInkArtifact, joinsBatch, joinsInk, startsInk, INK_JOIN_GAP, type InkCanvas, type InkStroke } from '../src/design-canvas/canvas-ink.js';

const red = { color: '#c8372d', width: .04 }; // color-literal-ok: test data
const stroke = (points: Array<[number, number]>): InkStroke => ({ points: points.map(([x, y]) => ({ x, y })), style: red });

test('a sketch is recognised only as a 2D-drawing PNG with the sketch name; an uploaded picture of that name is not one', () => {
  const name = inkName(new Date('2026-10-12T10:00:00.000Z'));
  assert.equal(name, '手绘-2026-10-12T10-00-00-000Z.png');
  assert.equal(isInkArtifact({ name, mediaType: 'image/png', kind: 'drawing2d' }), true);
  assert.equal(isInkArtifact({ name, mediaType: 'image/png', kind: 'image' }), false, 'picture uploads are kind image');
  assert.equal(isInkArtifact({ name: '场地.png', mediaType: 'image/png', kind: 'drawing2d' }), false, 'a renamed sketch is an ordinary picture');
  assert.equal(isInkArtifact({ name, mediaType: 'image/jpeg', kind: 'drawing2d' }), false);
  assert.equal(isInkArtifact(undefined), false);
});

test('a sketch card covers its strokes with their width, never smaller than the smallest card, centred', () => {
  assert.deepEqual(inkBounds([stroke([[100, 100], [300, 220]])]), { x: 94, y: 94, width: 212, height: 132 });
  const small = inkBounds([stroke([[10, 10], [20, 12]])]);
  assert.deepEqual({ width: small.width, height: small.height }, { width: 80, height: 60 });
  assert.equal(small.x + small.width / 2, 15); assert.equal(small.y + small.height / 2, 11);
});

test('strokes wider than one card can hold (drawn far zoomed out) do not fit a sketch', () => {
  assert.equal(fitsInk([stroke([[0, 0], [INK_MAX_EXTENT, 10]])]), true);
  assert.equal(fitsInk([stroke([[0, 0], [INK_MAX_EXTENT + 1, 10]])]), false);
  assert.equal(fitsInk([stroke([[0, 0], [10, 10]]), stroke([[0, 20000], [10, 20010]])]), false);
});

test('a stroke joins the sketch being drawn only when it comes within reach of it', () => {
  const box = inkBounds([stroke([[0, 0], [100, 100]])]);
  assert.equal(joinsInk(box, stroke([[150, 150], [200, 200]])), true);
  assert.equal(joinsInk(box, stroke([[box.x + box.width + INK_JOIN_GAP + 10, 0], [box.x + box.width + INK_JOIN_GAP + 50, 10]])), false);
});

test('a drag draws the pen line or the chosen shape; a press that barely moves on screen is a click, not a mark', () => {
  const pen = { tool: 'pen' as const, style: red };
  assert.equal(inkStroke(pen, [{ x: 0, y: 0 }, { x: 1, y: 1 }], 1), undefined, 'under three screen pixels');
  assert.ok(inkStroke(pen, [{ x: 0, y: 0 }, { x: 1, y: 1 }], 4), 'the same travel zoomed in is a line');
  const line = inkStroke(pen, [{ x: 0, y: 0 }, { x: .2, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], 1)!;
  assert.deepEqual(line.points, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], 'points closer than a screen pixel are dropped');
  const rect = inkStroke({ tool: 'shape', style: red, shape: 'rect' }, [{ x: 0, y: 0 }, { x: 5, y: 9 }, { x: 40, y: 30 }], 1)!;
  assert.deepEqual(rect.points, [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }, { x: 0, y: 0 }], 'a shape spans the drag ends');
  assert.equal(inkStroke({ tool: 'shape', style: red, shape: 'arrow' }, [{ x: 0, y: 0 }, { x: 100, y: 0 }], 1)!.points.length, 5);
});

test('a press starts a sketch on empty canvas or over a sketch, never on a card, a link, a control or outside the canvas', () => {
  const element = (matches: string[]) => ({ closest: (selector: string) => selector.split(',').map(value => value.trim()).some(value => matches.includes(value)) ? {} : null }) as unknown as Element;
  assert.equal(startsInk(element(['.react-flow__pane'])), true);
  assert.equal(startsInk(element(['.react-flow__pane', '.react-flow__node'])), false);
  assert.equal(startsInk(element(['.react-flow__pane', '.react-flow__node', '.design-resource-card.is-ink'])), true);
  assert.equal(startsInk(element(['.react-flow__pane', '.react-flow__edge'])), false);
  assert.equal(startsInk(element(['.react-flow__pane', 'button'])), false);
  assert.equal(startsInk(element([])), false);
  assert.equal(startsInk(null), false);
});

test('a sketch is drawn into its picture at its scale, each stroke in its own colour and width', () => {
  const calls: string[] = [];
  const context = { strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
    setTransform: (...args: number[]) => calls.push(`t ${args.join(',')}`), beginPath: () => calls.push('begin'), moveTo: (x: number, y: number) => calls.push(`m ${x},${y}`), lineTo: (x: number, y: number) => calls.push(`l ${x},${y}`),
    stroke() { calls.push(`s ${this.strokeStyle} ${this.lineWidth}`); } } as unknown as InkCanvas;
  drawInk(context, [stroke([[10, 20], [30, 40]]), { points: [{ x: 0, y: 0 }, { x: 5, y: 5 }], style: { color: '#2c6bb5', width: .08 } }], { x: 0, y: 10, width: 100, height: 60 }, 2); // color-literal-ok: test data
  assert.deepEqual(calls, ['t 2,0,0,2,0,-20', 'begin', 'm 10,20', 'l 30,40', 's #c8372d 4', 'begin', 'm 0,0', 'l 5,5', 's #2c6bb5 8']);
});

test('a press on a card without a drawing surface starts a sketch attached to that card; another card starts another sketch', () => {
  const element = (matches: string[], id?: string) => ({ closest: (selector: string) => selector.split(',').map(value => value.trim()).some(value => matches.includes(value)) ? { getAttribute: (name: string) => name === 'data-id' ? id ?? null : null } : null }) as unknown as Element;
  const onTask = element(['.react-flow__pane', '.react-flow__node', '.react-flow__node.is-sketchable', 'button'], 'task-1');
  assert.equal(startsInk(onTask), true, 'the pen is modal: a button on the card draws too');
  assert.equal(inkHost(onTask), 'task-1');
  assert.equal(inkHost(element(['.react-flow__pane'])), undefined, 'empty canvas has no host');
  assert.equal(startsInk(element(['.react-flow__pane', '.react-flow__node'], 'svg-1')), false, 'a card with its own surface draws there');
  const red = { color: '#c8372d', width: .04 }; // color-literal-ok: test data
  const stroke: InkStroke = { points: [{ x: 10, y: 10 }, { x: 40, y: 30 }], style: red };
  const batch = { strokes: [stroke], box: inkBounds([stroke]), host: 'task-1' };
  assert.equal(joinsBatch(batch, stroke, 'task-1'), true);
  assert.equal(joinsBatch(batch, stroke, 'task-2'), false, 'another host is another sketch');
  assert.equal(joinsBatch(batch, stroke, undefined), false, 'empty canvas next to a card is a free sketch');
});

test('an attached sketch is placed relative to its card, a free one where it was drawn', () => {
  const box = { x: 300, y: 220, width: 80, height: 60 };
  assert.deepEqual(inkPosition(box, { x: 280, y: 200 }), { x: 20, y: 20 });
  assert.deepEqual(inkPosition(box), { x: 300, y: 220 });
});

test('an attached sketch is offset from where its card is shown, not where it is saved', () => {
  const box = { x: 300, y: 620, width: 80, height: 60 };
  // Row layout moved the host down 400 from its saved place; the sketch drawn over it lands on it.
  const origin = inkOrigin({ x: 280, y: 200 }, { x: 280, y: 600 });
  assert.deepEqual(inkPosition(box, origin), { x: 20, y: 20 });
  assert.deepEqual(inkOrigin({ x: 280, y: 200 }, undefined), { x: 280, y: 200 }, 'a host not drawn falls back to its saved place');
  assert.equal(inkOrigin(undefined, { x: 1, y: 1 }), undefined, 'no saved host: the sketch stays free');
});
