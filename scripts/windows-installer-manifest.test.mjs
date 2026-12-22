// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validateInstallerPayload } from './windows-installer-manifest.mjs';

test('installer refuses unlisted files, altered bytes and links before compilation', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-manifest-test-'));
  const content = Buffer.from('MZfixture');
  const hash = createHash('sha256').update(content).digest('hex');
  try {
    writeFileSync(join(root, 'app.exe'), content);
    writeFileSync(join(root, 'SHA256SUMS'), hash + '  app.exe\n');
    assert.deepEqual(validateInstallerPayload(root), ['app.exe']);
    writeFileSync(join(root, 'surprise.txt'), 'unexpected');
    assert.throws(() => validateInstallerPayload(root), /Unlisted/);
    rmSync(join(root, 'surprise.txt'));
    writeFileSync(join(root, 'app.exe'), 'tampered');
    assert.throws(() => validateInstallerPayload(root), /hash mismatch/);
    writeFileSync(join(root, 'app.exe'), content);
    symlinkSync(join(root, 'app.exe'), join(root, 'linked.exe'));
    assert.throws(() => validateInstallerPayload(root), /links/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('installer rejects traversal and case-insensitive duplicate manifest entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-manifest-test-'));
  try {
    const hash = '0'.repeat(64);
    writeFileSync(join(root, 'SHA256SUMS'), hash + '  ../outside.exe\n');
    assert.throws(() => validateInstallerPayload(root), /Unsafe/);
    writeFileSync(join(root, 'SHA256SUMS'), hash + '  a.exe\n' + hash + '  A.exe\n');
    assert.throws(() => validateInstallerPayload(root), /Duplicate/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
