// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudLifecycle } from '../src/lifecycle.js';
const tick = () => new Promise(resolve => setImmediate(resolve));

test('fatal during startup prevents admission when the owner attaches', async () => {
  const events: string[] = [];
  const lifecycle = cloudLifecycle({ exit: code => { events.push(`exit:${code}`); }, report: () => {} });
  lifecycle.stop(true);
  assert.equal(lifecycle.stopping, true);
  lifecycle.attach({ stopAdmission() { events.push('fence'); }, async close() { events.push('close'); } });
  assert.deepEqual(events, ['fence']);
  lifecycle.stop(); lifecycle.stop(true);
  await tick();
  assert.deepEqual(events, ['fence', 'close', 'exit:1']);
});

test('fatal upgrades an in-progress graceful stop and cleanup failure remains nonzero', async () => {
  const exits: number[] = [];
  let release!: () => void;
  const closed = new Promise<void>(resolve => { release = resolve; });
  const lifecycle = cloudLifecycle({ exit: code => { exits.push(code); }, report: () => {} });
  lifecycle.attach({ stopAdmission() {}, close: () => closed });
  lifecycle.stop(); lifecycle.stop(true); release();
  await tick();
  assert.deepEqual(exits, [1]);
  const broken = cloudLifecycle({ exit: code => { exits.push(code); }, report: () => {} });
  broken.attach({ stopAdmission() {}, async close() { throw new Error('cleanup failed'); } });
  broken.stop(); await tick();
  assert.deepEqual(exits, [1, 1]);
});

test('hung cleanup has a bounded forced failure exit', async () => {
  const exits: number[] = [];
  const lifecycle = cloudLifecycle({ exit: code => { exits.push(code); }, report: () => {}, timeoutMs: 10 });
  lifecycle.attach({ stopAdmission() {}, close: () => new Promise(() => {}) });
  lifecycle.stop(true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(exits, [1]);
});
