// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertContract } from '../src/index.js';
import { assertContract as webContract } from '../src/web.js';
const record = JSON.parse(readFileSync(new URL('../fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8'));
delete record.imageRef; record.trigger = 'hotkey';
test('clipboard requests and receipts validate on server and browser boundaries', () => {
  const input = { record, imagePngBase64: 'iVBORw0KGgo=', position: { x: -12, y: 450 } };
  const output = { captureId: record.captureId, projectId: 'project', areaId: 'area', deviceId: 'local.capture', recordRef: { artifactId: 'record', version: 1 }, restoreUnavailable: true };
  for (const check of [assertContract, webContract]) {
    assert.deepEqual(check('CapturePasteRequest', input), input);
    assert.deepEqual(check('CapturePasteResponse', output), output);
    assert.throws(() => check('CapturePasteRequest', { ...input, position: { x: Infinity, y: 0 } }));
    assert.throws(() => check('CapturePasteRequest', { ...input, deviceId: 'spoofed' }));
  }
});

test('only the paste request opts into bounded large PNG strings; ordinary canonical JSON stays limited', async () => {
  const { canonicalJson } = await import('../src/json.js');
  const input = { record, imagePngBase64: Buffer.alloc(4 * 1024 * 1024).toString('base64') };
  assert.throws(() => canonicalJson(input), /limit/);
  for (const check of [assertContract, webContract]) {
    assert.deepEqual(check('CapturePasteRequest', input), input);
    assert.throws(() => check('CapturePasteRequest', { ...input, imagePngBase64: 'A'.repeat(11184813) }), /limit|Invalid/);
  }
});
