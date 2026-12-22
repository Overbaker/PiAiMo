// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { KnowledgeProcess } from '../src/knowledge/process.js';
import { KnowledgeWorkerIndex } from '../../../packages/experience-memory/src/knowledge/index.js';
import { SqliteMemoryStore } from '../../../packages/experience-memory/src/sqlite/index.js';
import { hash } from '../../../packages/experience-memory/src/contracts/index.js';
import { fixture, scope } from '../../../packages/experience-memory/test/fixture.js';

const root = resolve(import.meta.dirname, '../../..');
const python = join(root, '../../../packages/experience-memory/test/.aimo-build/knowledge-venv/bin/python'), cache = join(root, '../../../packages/experience-memory/test/.aimo-build/knowledge-models');
test('real existing Milvus worker indexes isolated memory scopes and protects newer revisions from old cleanup', { timeout: 120000, skip: !existsSync(python) || !existsSync(cache) }, async () => {
  const f = fixture(), journal = new SqliteMemoryStore(join(f.directory, 'index-journal.sqlite'));
  const options = { python, script: join(root, 'services/knowledge/worker.py'), cache, database: join(f.directory, 'vectors.db'), model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512, timeoutMs: 90000 };
  let process = new KnowledgeProcess(options);
  try {
    const { profile } = await process.request<{ profile: string }>('ping', {});
    const driver = { request<T>(action: string, payload: unknown): Promise<T> { return process.request(action, payload); } };
    const adapter = new KnowledgeWorkerIndex(driver, journal, profile, async s => { assert.equal(s.projectId, scope.projectId); });
    const doc = { scope, memoryId: 'tree-case', revision: 1, hash: hash('old'), text: 'Grasshopper 数据树：参数使用 Tree Access，保留空分支。', profile };
    await adapter.upsert(doc, 'v1'); await adapter.upsert(doc, 'v1');
    assert.equal((await adapter.search(scope, 'Grasshopper 数据树 空分支', 5)).hits[0]?.revision, 1);
    const personal = { ...scope, audience: 'personal' as const, subjectId: 'alice' };
    assert.equal((await adapter.search(personal, 'Grasshopper 数据树', 5)).hits.length, 0);
    await adapter.upsert({ ...doc, revision: 2, hash: hash('new'), text: 'Grasshopper 数据树新版：分支结构保持，显式处理 null。' }, 'v2');
    await adapter.remove(scope, doc.memoryId, 1, 'old-cleanup');
    assert.equal((await adapter.search(scope, '数据树 null', 5)).hits[0]?.revision, 2);
    await process.close(); process = new KnowledgeProcess(options);
    assert.equal((await adapter.search(scope, '数据树', 5)).hits[0]?.revision, 2);
    await adapter.remove(scope, doc.memoryId, 2, 'delete');
    assert.equal((await adapter.search(scope, '数据树', 5)).hits.length, 0);
  } finally { await process.close(); journal.close(); await f.close(); }
});
