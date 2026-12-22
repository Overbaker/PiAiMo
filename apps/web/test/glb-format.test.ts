// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectGlb } from '../src/glb-viewer.js';
function container(document: unknown): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(document)); const padded = Math.ceil(json.length / 4) * 4; const result = new ArrayBuffer(20 + padded); const bytes = new Uint8Array(result); bytes.fill(32, 20); bytes.set(json, 20); const view = new DataView(result);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, result.byteLength, true); view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true); return result;
}
test('GLB guard rejects external assets, truncated chunks and excessive decoded geometry', () => {
  assert.doesNotThrow(() => inspectGlb(container({ asset: { version: '2.0' } })));
  assert.throws(() => inspectGlb(container({ asset: { version: '2.0' }, images: [{ uri: 'https://example.test/texture.png' }] })), /自包含/);
  assert.throws(() => inspectGlb(container({ asset: { version: '2.0' }, buffers: [{ byteLength: 129 * 1024 * 1024 }] })), /128 MiB/);
  const truncated = container({ asset: { version: '2.0' } }); new DataView(truncated).setUint32(12, 0xffffffff, true); assert.throws(() => inspectGlb(truncated), /数据长度/);
});
