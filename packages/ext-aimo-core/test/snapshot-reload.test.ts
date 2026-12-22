// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { aimoDocuments, PromptContextDoc } from '../src/index.js';
import { ctx, fakeHost, identity, openCore } from './helpers.js';

test('aimo_reload_host delegates explicit refresh and exposes failures while retaining committed prompt documents', async () => {
  const host = fakeHost();
  let calls = 0;
  host.snapshot.refresh = async (context, input) => {
    assert.deepEqual({ ...context, signal: undefined }, { ...identity, durableConversationId: String(runtime.root.id), signal: undefined });
    assert.deepEqual(input, { reason: 'retry failed host' });
    calls++;
    return { ok: false, error: { code: 'refresh_failed', message: 'Previous snapshot retained.' } };
  };
  const runtime = await openCore(host);
  try {
    await runtime.root.commit(async tx => {
      const snapshot = await tx.doc(aimoDocuments['aimo.snapshot'], runtime.root.id);
      snapshot.snapshotId = 'committed'; snapshot.contentHash = 'hash';
      const prompt = await tx.doc(PromptContextDoc, runtime.root.id);
      prompt.snapshotId = 'committed';
    }, ctx);
    const before = JSON.stringify({
      snapshot: await runtime.harness.snapshot(aimoDocuments['aimo.snapshot'], runtime.root.id, ctx),
      prompt: await runtime.harness.snapshot(PromptContextDoc, runtime.root.id, ctx),
    });
    const result = await runtime.call('aimo_reload_host', { reason: 'retry failed host' });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result), /refresh_failed/);
    assert.equal(calls, 1);
    assert.equal(JSON.stringify({
      snapshot: await runtime.harness.snapshot(aimoDocuments['aimo.snapshot'], runtime.root.id, ctx),
      prompt: await runtime.harness.snapshot(PromptContextDoc, runtime.root.id, ctx),
    }), before);
  } finally { await runtime.close(); }
});
