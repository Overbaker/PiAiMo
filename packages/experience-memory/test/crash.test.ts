// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { fixture, scope, policy, event } from './fixture.js';
import type { Job } from '../src/contracts/index.js';

test('process exit after durable admission preserves attempts and resumes without replaying a result', async () => {
  const f = fixture();
  try {
    const receipt = await f.memory.ingest(event(f.s));
    const script = `
      import { SqliteMemoryStore } from ${JSON.stringify(new URL('../dist/sqlite/index.js', import.meta.url).href)};
      import { LearningQueue } from ${JSON.stringify(new URL('../dist/core/index.js', import.meta.url).href)};
      const store = new SqliteMemoryStore(${JSON.stringify(f.database)});
      const queue = new LearningQueue(store, () => ${f.now()});
      queue.claim(${JSON.stringify(receipt.jobId)}, ${JSON.stringify(policy)}, ${JSON.stringify(f.config)});
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(f.store.get<Job>('jobs', receipt.jobId)?.state, 'running');
    f.advance(1001); assert.equal(await f.memory.recover(scope), 1);
    const result = await f.memory.runNext(); assert.equal(result?.state, 'proposed'); assert.equal(result?.attempts.length, 2);
    assert.equal(result?.attempts[0]?.usage, undefined); assert.equal(result?.attempts[0]?.reserved, 1);
    assert.equal(await f.memory.runNext(), undefined); assert.equal((await f.memory.list(scope)).items.length, 1);
  } finally { await f.close(); }
});
