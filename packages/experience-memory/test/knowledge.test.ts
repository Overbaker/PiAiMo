// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { KnowledgeWorkerIndex } from '../src/knowledge/index.js';
import { fixture, scope } from './fixture.js';
import { hash } from '../src/contracts/index.js';

test('lost write acknowledgement is retried idempotently and delayed generation cannot replace a newer one', async () => {
  const f = fixture();
  try {
    let lose = true; const rows = new Set<string>();
    const worker = { async request<T>(action: string, raw: unknown): Promise<T> {
      const p = raw as { generation: string; sourceId: string };
      if (action === 'prepare') return { profile: 'p', chunks: [{ index: 0, content: 'text' }] } as T;
      if (action === 'upsert') { rows.add(p.generation); if (lose) { lose = false; throw new Error('ack lost'); } }
      if (action === 'delete') rows.delete(p.generation);
      if (action === 'search') return { results: [...rows].map(generation => ({ sourceId: 'm', generation, score: 0.4 })) } as T;
      return {} as T;
    } };
    const adapter = new KnowledgeWorkerIndex(worker, f.store, 'p', async () => {});
    const doc = { scope, memoryId: 'm', revision: 1, hash: hash('one'), text: 'one', profile: 'p' };
    await assert.rejects(adapter.upsert(doc, 'k1'), /ack lost/);
    assert.equal((await adapter.search(scope, 'one', 5)).hits.length, 0);
    await adapter.upsert(doc, 'k1'); assert.equal(rows.size, 1);
    await adapter.upsert({ ...doc, revision: 2, hash: hash('two'), text: 'two' }, 'k2');
    await assert.rejects(adapter.upsert(doc, 'k1'), /index_superseded/);
    await adapter.remove(scope, 'm', 1, 'delete1');
    assert.equal((await adapter.search(scope, 'two', 5)).hits[0]?.revision, 2);
  } finally { await f.close(); }
});
