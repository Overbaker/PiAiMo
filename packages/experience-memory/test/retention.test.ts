// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, scope, event } from './fixture.js';
import { FileBackups } from '../src/adapters/index.js';

test('encrypted library backups restore as new candidates without rewinding jobs or costs', async () => {
  const f = fixture();
  try {
    const directory = join(f.directory, 'backups');
    f.adapters.backup = { encrypted: new FileBackups(directory, randomBytes(32), f.now) };
    await f.memory.switchModules({ ...f.config, revision: 2, backup: 'encrypted' }, 1);
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    const backup = await f.memory.createBackup(scope);
    const file = readdirSync(directory).find(n => n.endsWith('.backup'))!;
    assert.equal(readFileSync(join(directory, file), 'utf8').includes(m.abstract), false);
    await f.memory.mutate(scope, { id: m.id, expected: 1, key: 'archive', action: 'archive', actor: 'test' });
    await f.memory.switchModules({ ...f.memory.modules(), revision: 3, mode: 'off' }, 2);
    assert.equal(await f.memory.restoreBackup(scope, backup.id, 'restore'), 1);
    assert.equal(f.memory.catalog.get(scope, m.id)?.revision, 3); assert.equal(f.memory.catalog.get(scope, m.id)?.state, 'candidate');
    assert.equal((await f.memory.jobs(scope)).items[0]?.state, 'proposed');
    assert.equal(await f.memory.restoreBackup(scope, backup.id, 'restore'), 1);
  } finally { await f.close(); }
});

test('purge removes body and cached receipts, invalidates older backups, and preserves another scope', async () => {
  const f = fixture();
  try {
    const backups = new FileBackups(join(f.directory, 'backups'), randomBytes(32), f.now); f.adapters.backup = { encrypted: backups };
    await f.memory.switchModules({ ...f.config, revision: 2, backup: 'encrypted' }, 1);
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); await f.memory.flushIndex(); const m = (await f.memory.list(scope)).items[0]!;
    const backup = await f.memory.createBackup(scope);
    const otherScope = { ...scope, projectId: 'other' };
    const foreign = await backups.write(otherScope, { version: 1, scope: otherScope, memories: [], bodies: [] }, 1000000, 0);
    await f.memory.mutate(scope, { id: m.id, expected: 1, key: 'archive', action: 'archive', actor: 'test' });
    f.advance(120000);
    const cleanup = await f.memory.purge(scope, [m.id], 'purge'); assert.equal(cleanup.pending, 0);
    assert.equal(f.memory.catalog.get(scope, m.id, 1), undefined);
    assert.equal(f.store.scan('revisions').length, 0); assert.equal((await f.memory.list(scope)).items.length, 0);
    await assert.rejects(backups.read(scope, backup.id), /backup_predates_deletion|backup_unreadable/);
    assert.deepEqual((await backups.read(otherScope, foreign.id)).scope, otherScope);
    assert.equal(JSON.stringify(f.store.scan('commands')).includes(m.abstract), false);
    await assert.rejects(f.adapters.artifact.local!.read(scope, m.bodyRef));
    await f.memory.switchModules({ ...f.memory.modules(), revision: 3, mode: 'off' }, 2);
    await assert.rejects(f.memory.restoreBackup(scope, backup.id, 'resurrect'), /backup_predates_deletion|backup_unreadable/);
  } finally { await f.close(); }
});

test('backup TTL is enforced independently of normal session cleanup', async () => {
  const f = fixture();
  try {
    const backups = new FileBackups(join(f.directory, 'ttl'), randomBytes(32), f.now);
    const info = await backups.write(scope, { version: 1, scope, memories: [], bodies: [] }, 10, 0);
    f.advance(11); await assert.rejects(backups.read(scope, info.id), /backup_expired/); assert.equal(await backups.prune(scope), 1);
  } finally { await f.close(); }
});
