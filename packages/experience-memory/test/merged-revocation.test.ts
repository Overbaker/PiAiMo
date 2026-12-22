// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { FileBackups } from '../src/adapters/index.js';
import { fixture, scope, source, event, candidate } from './fixture.js';

test('one revoked source suppresses a merged memory and its old backup even after backup switching', async () => {
  const f = fixture({ async review(req) { const s = req.snapshot.sources[0]!, c = candidate(s); c.facts[0]!.id = s.ref.id; return { candidates: [c], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 } }; } });
  try {
    const backups = new FileBackups(join(f.directory, 'backups'), randomBytes(32), f.now); f.adapters.backup = { first: backups };
    await f.memory.switchModules({ ...f.config, revision: 2, backup: 'first' }, 1);
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    const second = source('Preserve branch names too.', 'second'); f.sources.add(scope, second);
    await f.memory.ingest(event(second, 2)); await f.memory.runNext();
    const [a, b] = (await f.memory.list(scope)).items;
    const merged = await f.memory.merge(scope, { targetId: a!.id, expected: a!.revision, sources: [{ id: b!.id, revision: b!.revision }], key: 'merge', actor: 'user' });
    await f.memory.mutate(scope, { id: merged.id, expected: merged.revision, action: 'publish', key: 'publish', actor: 'user' });
    const backup = await f.memory.createBackup(scope);
    await f.memory.switchModules({ ...f.config, revision: 3 }, 2);
    await f.memory.revoke(scope, second.ref.id);
    await assert.rejects(f.memory.read(scope, merged.id, 'detail'), /source_revoked/);
    await assert.rejects(backups.read(scope, backup.id), /backup_predates_deletion/);
    assert.equal((await f.memory.search(scope, 'tree', { host: 'GH8' })).hits.length, 0);
  } finally { await f.close(); }
});
