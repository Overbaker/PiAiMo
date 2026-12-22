// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from '../durable-conversations-fixture.js';
import { CloudError } from '../../src/store.js';
import { ConversationRuntimeTable } from '../../src/durable/conversations-metadata.js';

let seed = 0x51a1;
const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
test('S1: fuzz request runtimes, environment and stored defaults without admitting legacy work', async () => {
  const f = await fixture();
  const previous = { runtime: process.env.AIMO_DEFAULT_RUNTIME, enabled: process.env.AIMO_DURABLE_ENABLED };
  try {
    const runtimes = [undefined, 'durable-1', 'legacy-0.85', '', 'legacy', null, 0, {}, []];
    const defaults = [undefined, 'legacy-0.85', 'durable-1', '', 'invalid'];
    for (let i = 0; i < 100; i++) {
      const runtime = runtimes[random(runtimes.length)];
      const value = defaults[random(defaults.length)];
      if (value === undefined) delete process.env.AIMO_DEFAULT_RUNTIME; else process.env.AIMO_DEFAULT_RUNTIME = value;
      process.env.AIMO_DURABLE_ENABLED = random(2) ? '0' : '1';
      f.http.durable.settings.setRuntime(f.project.projectId, random(2) ? 'legacy-0.85' : 'durable-1');
      const before = f.admissions.length;
      const result = await f.request(`/projects/${f.project.projectId}/conversations`, 'POST', { title: `Fuzz ${i}`, ...(runtime === undefined ? {} : { runtime }) });
      if (runtime === undefined || runtime === 'durable-1') {
        assert.equal(result.status, 201);
        const conversation = await result.json();
        assert.equal(conversation.runtime, 'durable-1');
        assert.equal(f.admissions.length, before + 1);
      } else {
        assert.equal(result.status, runtime === 'legacy-0.85' ? 410 : 400);
        if (runtime === 'legacy-0.85') assert.equal((await result.json()).code, 'runtime_unsupported');
        assert.equal(f.admissions.length, before);
      }
      assert.equal(f.http.durable.settings.read(f.project.projectId).defaultRuntime, 'durable-1');
    }
  } finally {
    if (previous.runtime === undefined) delete process.env.AIMO_DEFAULT_RUNTIME; else process.env.AIMO_DEFAULT_RUNTIME = previous.runtime;
    if (previous.enabled === undefined) delete process.env.AIMO_DURABLE_ENABLED; else process.env.AIMO_DURABLE_ENABLED = previous.enabled;
    await f.close();
  }
});

test('S1: missing metadata stays missing across restart and every model mutation fails closed', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 60; i++) {
      const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: `Metadata ${i}` });
      const mode = random(3);
      if (mode === 0) f.service.store.db.prepare('DELETE FROM durable_conversations WHERE conversation_id=?').run(conversation.conversationId);
      if (mode === 1) {
        f.service.store.db.prepare('DELETE FROM durable_conversations WHERE conversation_id=?').run(conversation.conversationId);
        f.http.durable.metadata.insert(conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
      }
      const table = new ConversationRuntimeTable(f.service.store);
      if (mode === 0) assert.throws(() => table.read(conversation.conversationId), (error: unknown) => error instanceof CloudError && error.status === 404 && error.error.code === 'conversation_not_found');
      const before = f.calls.length;
      const mutation = f.http.model.submit(f.actor, conversation.conversationId, { clientRequestId: `input-${i}`, intent: 'No legacy work', boardId: f.project.defaultBoardId,
        expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
      if (mode === 2) { await mutation; assert.equal(f.calls.at(-1), 'start'); }
      else { await assert.rejects(mutation, (error: unknown) => error instanceof CloudError && error.error.code === (mode === 0 ? 'conversation_not_found' : 'runtime_unsupported')); assert.equal(f.calls.length, before); }
    }
    assert.equal(f.service.store.all('run').length, 0);
  } finally { await f.close(); }
});
