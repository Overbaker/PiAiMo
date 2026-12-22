// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Annotation } from '@aimo/contracts/web';
import { displayBox, inCreationOrder, markedPageNumbers, markText, newMarkId, pageMarks, placeMarks, toDisplay, toSource, turn, unturn, type QuarterTurn } from '../src/design-canvas/annotation-layer.js';
import { containedRotatedImagePoint } from '../src/design-canvas/image-point.js';

const rotations: QuarterTurn[] = [0, 90, 180, 270];
const frames = { square: { width: 300, height: 300 }, wide: { width: 400, height: 200 }, tall: { width: 200, height: 400 } };
const images = { square: { width: 500, height: 500 }, wide: { width: 800, height: 400 }, tall: { width: 400, height: 800 } };
const close = (actual: { x: number; y: number } | undefined, expected: { x: number; y: number }, message: string) => {
  assert.ok(actual, message); assert.ok(Math.abs(actual.x - expected.x) < 1e-9 && Math.abs(actual.y - expected.y) < 1e-9, `${message}: ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`);
};

test('display box fits the turned page whole and centred in every frame shape', () => {
  assert.deepEqual(displayBox(frames.wide, images.wide, 0), { left: 0, top: 0, width: 400, height: 200 });
  assert.deepEqual(displayBox(frames.wide, images.wide, 90), { left: 150, top: 0, width: 100, height: 200 }, 'a turned 2:1 page is 1:2 and never clipped');
  assert.deepEqual(displayBox(frames.tall, images.wide, 270), { left: 0, top: 0, width: 200, height: 400 });
  assert.deepEqual(displayBox(frames.square, images.wide, 180), { left: 0, top: 75, width: 300, height: 150 });
  assert.equal(displayBox({ width: 0, height: 10 }, images.wide, 0), undefined);
});

test('toDisplay(toSource(p)) = p for 0/90/180/270 on square, 2:1 and 1:2 frames and pages', () => {
  for (const [frameName, frame] of Object.entries(frames)) for (const [imageName, image] of Object.entries(images)) for (const rotation of rotations) {
    const box = displayBox(frame, image, rotation)!;
    for (const [fx, fy] of [[0, 0], [1, 1], [.25, .75], [.9, .1], [.5, .5]] as const) {
      const point = { x: box.left + fx * box.width, y: box.top + fy * box.height };
      const source = toSource(frame, image, point, rotation);
      close(toDisplay(frame, image, source!, rotation), point, `${frameName}/${imageName}/${rotation}`);
      close(unturn(turn(source!, rotation), rotation), source!, 'turn/unturn');
    }
  }
});

test('a clicked corner maps to the expected source corner at each rotation', () => {
  // The visible top-left corner of the picture shows this source corner (CSS rotate is clockwise).
  const topLeft = { 0: { x: 0, y: 0 }, 90: { x: 0, y: 1 }, 180: { x: 1, y: 1 }, 270: { x: 1, y: 0 } } as const;
  const bottomRight = { 0: { x: 1, y: 1 }, 90: { x: 1, y: 0 }, 180: { x: 0, y: 0 }, 270: { x: 0, y: 1 } } as const;
  for (const frame of Object.values(frames)) for (const image of Object.values(images)) for (const rotation of rotations) {
    const box = displayBox(frame, image, rotation)!;
    close(toSource(frame, image, { x: box.left, y: box.top }, rotation), topLeft[rotation], `top-left ${rotation}`);
    close(toSource(frame, image, { x: box.left + box.width, y: box.top + box.height }, rotation), bottomRight[rotation], `bottom-right ${rotation}`);
  }
  // Spec scenario: a 2:1 landscape turned 90°, clicked at its visible top-left, is the source bottom-left, drawn where clicked.
  const box = displayBox(frames.wide, images.wide, 90)!;
  assert.deepEqual(toSource(frames.wide, images.wide, { x: box.left, y: box.top }, 90), { x: 0, y: 1 });
  assert.deepEqual(toDisplay(frames.wide, images.wide, { x: 0, y: 1 }, 90), { x: box.left, y: box.top });
  assert.equal(toSource(frames.wide, images.wide, { x: box.left - 1, y: 10 }, 90), undefined, 'letterbox margins are not on the page');
});

test('image-point keeps delegating to the shared transform', () => {
  for (const rotation of rotations) assert.deepEqual(containedRotatedImagePoint(frames.wide, images.tall, { x: 210, y: 30 }, rotation), toSource(frames.wide, images.tall, { x: 210, y: 30 }, rotation));
});

const mark = (annotationId: string, pageId = 'page-1', text = 'x'): Annotation => ({ annotationId, artifactRef: { artifactId: 'a', version: 1 }, pageId, coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#b95736', kind: 'text', position: { x: .5, y: .5 }, text }); // color-literal-ok: test data

test('numbers follow creation order, survive an edit (stored as remove-and-append) and keep older marks first', () => {
  const first = newMarkId(1000, 'r1'), second = newMarkId(2000, 'r2'), third = newMarkId(3000, 'r3');
  // The board after editing the first mark: it moved to the end.
  const board = [mark(second), mark('legacy-uuid'), mark(third), mark(first, 'page-1', 'edited'), mark(newMarkId(500, 'other'), 'page-3')];
  assert.deepEqual(pageMarks(board, { artifactId: 'a', version: 1 }, 'page-1').map(value => value.annotationId), ['legacy-uuid', first, second, third]);
  assert.deepEqual(markedPageNumbers(board, { artifactId: 'a', version: 1 }), [1, 3]);
  assert.deepEqual(pageMarks(board, { artifactId: 'a', version: 2 }, 'page-1'), []);
  assert.deepEqual(inCreationOrder([mark(third), mark(first)]).map(value => value.annotationId), [first, third]);
  assert.match(first, /^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'a valid protocol id');
});

test('mark text is trimmed to 1–2000 characters', () => {
  assert.equal(markText('  窗洞改成落地窗 \n'), '窗洞改成落地窗');
  assert.equal(markText('   '), undefined);
  assert.equal(markText('a'.repeat(2001)), undefined);
  assert.equal(markText('a'.repeat(2000))?.length, 2000);
});

test('placed marks follow the rotation of the box they are drawn in', () => {
  const region: Annotation = { ...mark('r'), kind: 'stroke', points: [{ x: .1, y: .2 }, { x: .5, y: .2 }, { x: .5, y: .6 }, { x: .1, y: .6 }, { x: .1, y: .2 }], width: .01, text: '柱子加粗' } as Annotation;
  const [point, outline] = placeMarks([{ ...mark('p'), position: { x: .25, y: .5 } } as Annotation, region], 90);
  assert.deepEqual(point, { number: 1, annotationId: 'p', kind: 'point', at: { x: .5, y: .25 }, text: 'x' });
  assert.equal(outline?.kind, 'region'); assert.equal(outline!.number, 2);
  if (outline?.kind === 'region') { close(outline.label, { x: .4, y: .1 }, 'region label at displayed top-left'); assert.equal(outline.text, '柱子加粗'); }
});
