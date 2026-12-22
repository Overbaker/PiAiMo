// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { inputRequirements, type BriefInput } from '../src/anchor-seeding.js';

const source: BriefInput['source'] = { kind: 'intent', runId: 'unit-alias-regression' };
const extract = (text: string) => inputRequirements([{ source, label: 'brief', text }]);

test('uploaded or spoken English metric units retain the complete requirement and source', () => {
  for (const unit of ['metre', 'metres', 'meter', 'meters', 'millimetres', 'millimeters', 'centimetres', 'centimeters', 'kilometres', 'kilometers', 'square metres', 'square meters', 'cubic metres', 'cubic meters']) {
    const text = `The design height SHALL be at most 24 ${unit}.`;
    const rows = extract(text);
    assert.equal(rows.length, 1, unit);
    assert.equal(rows[0]!.text, text);
    assert.deepEqual(rows[0]!.source, source);
    assert.equal(rows[0]!.target, undefined, 'recognizing a unit does not invent a measurable target');
  }
});

test('English alias recognition respects word boundaries and qualitative/code exclusion', () => {
  for (const text of ['Compare 24 methods.', 'Choose 24 metrestone panels.', 'Use 24 metered services.', 'Specify 24 metres2.', 'The height in metres should feel generous.', '```text\nHeight must be 24 metres\n```']) {
    assert.deepEqual(extract(text), [], text);
  }
});

test('existing abbreviated and Chinese requirements keep exact sentence identity across unrelated additions', () => {
  const original = ['Height must be at most 24 m.', 'Area must be at least 200 m².', '高度不超过24米'];
  const before = extract(original.join('\n'));
  const after = extract(['New wall length must be at least 12 metres.', ...original].join('\n'));
  assert.equal(before.length, 3);
  assert.equal(after.length, 4);
  assert.deepEqual(after.slice(1), before);
});

test('metric aliases preserve both contradictory requirements instead of silently solving them', () => {
  const rows = extract('Height must be at least 30 metres.\nHeight must be at most 24 meters.');
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0]!.anchorId, rows[1]!.anchorId);
  assert.match(rows[0]!.text, /at least 30/);
  assert.match(rows[1]!.text, /at most 24/);
});
