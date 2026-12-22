// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../src/journal.js';

test('failed Journal initialization closes its database before propagating the original failure', context => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-journal-initialization-'));
  const pairedPath = join(directory, 'paired.sqlite');
  const invalidPath = join(directory, 'missing-schema.sqlite');
  new Journal(pairedPath, 'original-pairing', true).close();
  new DatabaseSync(invalidPath).close();
  const originalClose = DatabaseSync.prototype.close;
  const released: DatabaseSync[] = [];
  context.mock.method(DatabaseSync.prototype, 'close', function (this: DatabaseSync) {
    released.push(this);
    return originalClose.call(this);
  });
  try {
    assert.throws(() => new Journal(pairedPath, 'wrong-pairing'), { code: 'journal_identity_mismatch' });
    assert.throws(() => new Journal(invalidPath, 'original-pairing'), /no such table: metadata/);
    assert.equal(released.length, 2);
    for (const database of released) assert.throws(() => database.prepare('SELECT 1'), /not open|closed/);
    context.mock.restoreAll();
    // On Windows this also proves no failed constructor retained a deletion-blocking handle.
    rmSync(directory, { recursive: true });
  } finally { context.mock.restoreAll(); rmSync(directory, { recursive: true, force: true }); }
});
