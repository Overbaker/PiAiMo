// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertNoReleasePrivateState } from './release-private-state.mjs';

test('transfer, lease and account state refuse before Windows packaging or runtime installation', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-release-state-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const nested = join(directory, 'lib', 'connector', 'workspace'); mkdirSync(nested, { recursive: true });
  for (const name of ['transfers.sqlite', 'transfers.sqlite-wal', 'TRANSFERS.SQLITE-SHM', 'journal.sqlite', 'pairing.json', 'owner.lock']) {
    const file = join(nested, name); writeFileSync(file, 'private fixture bytes');
    assert.throws(() => assertNoReleasePrivateState(directory), /Private state/);
    const packaged = spawnSync(process.execPath, ['scripts/package-windows-workbench.mjs', directory, 'missing-runtime'], { encoding: 'utf8' });
    assert.notEqual(packaged.status, 0); assert.match(packaged.stderr, /Private state/); assert.doesNotMatch(packaged.stderr, /Windows PE required|Node 22/);
    rmSync(file);
  }
  writeFileSync(join(nested, 'local-files.js'), 'export const reader = true;');
  assert.doesNotThrow(() => assertNoReleasePrivateState(directory));
});

test('release inspection never follows a link to account state outside the payload', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-release-link-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const outside = join(directory, 'outside'); const payload = join(directory, 'payload'); mkdirSync(outside); mkdirSync(payload);
  writeFileSync(join(outside, 'transfers.sqlite'), 'private'); symlinkSync(outside, join(payload, 'escape'));
  assert.throws(() => assertNoReleasePrivateState(payload), /link or special/);
});
