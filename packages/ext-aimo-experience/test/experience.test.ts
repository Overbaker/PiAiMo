// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import type { HostApi } from '@aimo/host-api';
import { defineExtension, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { createExtension, ExperienceState, ModelRoles, startExperienceRun } from '../src/index.js';
import { ctx, identity, open } from './helpers.js';

const receipt = { runId: 'run', state: 'captured' as const, reason: 'fixture', entryIds: ['entry'], latencyMs: 1, rejectedSecrets: 0, rejectedInvalid: 0, at: new Date().toISOString(), trigger: 'run_completed' as const };
const host = (): HostApi => ({ experience: {
  run: async () => ({ ok: true, value: { runId: 'run', phase: 'terminal', intent: 'facade' } }),
  recall: async () => ({ ok: true, value: { text: 'Recalled facade', evidence: { at: '2026-10-12T00:00:00Z', budgetBytes: 6000, bytes: 20, queryDigest: 'digest', entries: [] } } }),
  capture: async () => ({ ok: true, value: receipt }), read: async () => ({ ok: false, error: { code: 'experience_entry_not_found', message: 'revoked' } }),
  write: async () => ({ ok: true, value: { entry: { entryId: 'manual-entry' } } }),
} } as unknown as HostApi);

it('one conversation-owned background observer survives repeated admissions without blocking idle', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 6 }), async replays => {
    const h = host(); let captures = 0;
    h.experience!.capture = async bound => { assert.equal(bound.principalId, identity.principalId); captures++; return { ok: true, value: receipt }; };
    const runtime = await open([createExtension(h)]);
    try {
      const first = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
      for (let i = 0; i < replays; i++) assert.equal(await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx), first);
      const deadline = Date.now() + 3000;
      while (!(await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture) {
        assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(captures, 1);
      const record = await runtime.harness.getTask(first as never, ctx);
      assert.equal(record?.background, true); assert.equal(record?.owner, undefined); assert.equal(record?.state.status, 'terminal');
      const doc = await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx);
      assert.equal(doc?.runs.run?.capture?.state, 'captured'); assert.ok(doc?.runs.run?.recall);
    } finally { await runtime.close(); }
  }), { seed: 3102, numRuns: 12 });
});

it('core-only conversations have no experience tool, recall section, capture or observer', async () => {
  const core = defineExtension({ name: 'aimo-core' }), h = host();
  let calls = 0; h.experience!.recall = async () => { calls++; return { ok: true, value: undefined }; };
  const runtime = await open([core, createExtension(h)], [core]);
  try {
    const agent = await runtime.root.agent(ctx);
    assert.deepEqual(agent.tools, []); assert.deepEqual(agent.sections, []);
    assert.equal(await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx), undefined);
    assert.equal(await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx), undefined);
    assert.equal(calls, 0);
  } finally { await runtime.close(); }
});

it('prompt recall rechecks the store each preparation and never serves a revoked cached result', async () => {
  const h = host(); const extension = createExtension(h); const runtime = await open([extension]);
  try {
    const section = extension.sections![0]!;
    const input = { conversationId: runtime.root.id, read: runtime.harness } as never;
    assert.equal(await section.render(input, ctx), 'Recalled facade');
    h.experience!.recall = async () => ({ ok: true, value: undefined });
    assert.equal(await section.render(input, ctx), undefined);
    h.experience!.run = async () => ({ ok: false, error: { code: 'unauthorized', message: 'revoked' } });
    assert.equal(await section.render(input, ctx), undefined);
    h.experience!.run = async () => { throw new Error('backend unavailable'); };
    assert.equal(await section.render(input, ctx), undefined, 'a section throw would retain previously shown recall');
  } finally { await runtime.close(); }
});

it('read revocation remains a store refusal and manual capture is recorded without claiming verification', async () => {
  const h = host(); const runtime = await open([createExtension(h)]);
  try {
    assert.equal((await runtime.call('aimo_experience', { action: 'read', libraryId: 'project', entryId: 'entry' })).isError, true);
    assert.equal((await runtime.call('aimo_experience', { action: 'capture', runId: 'run', note: 'facade spacing' })).isError, false);
    const doc = await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx);
    assert.equal(doc?.runs.run?.manual?.entryId, 'manual-entry');
    const first = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
    assert.ok(first, 'a manual capture tool task must not suppress the automatic observer');
  } finally { await runtime.close(); }
});

it('automatic capture prefers DeepSeek Flash over workerFast and records its revision', async () => {
  const h = host(); let answer: unknown;
  h.experience!.capture = async (_bound, _runId, gate) => { answer = await gate({ system: 'Distill facts', user: 'facade' }, new AbortController().signal); return { ok: true, value: receipt }; };
  const runtime = await open([createExtension(h)]);
  try {
    const provider = runtime.faux.provider.id;
    await runtime.root.commit(async tx => {
      const roles = (await tx.doc(ModelRoles, runtime.root.id)).roles;
      roles.workerFast = { role: 'workerFast', provider, id: 'parent', configRevision: 'expensive-worker' };
      roles.workerDeepSeekFlash = { role: 'workerDeepSeekFlash', provider, id: 'capture', configRevision: 'fixture-configuration' };
    }, ctx);
    runtime.faux.setResponses([fauxAssistantMessage('{"entries":[]}')]);
    const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
    const deadline = Date.now() + 3000;
    while (!(await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10)); }
    assert.match(JSON.stringify(answer), /entries/); assert.match(JSON.stringify(answer), /capture/);
    assert.ok(id);
    const state = await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx);
    assert.match(JSON.stringify(state?.runs.run?.model), /fixture-configuration/);
  } finally { await runtime.close(); }
});

it('existing conversations use current service Flash configuration instead of their stale model-role snapshot', async () => {
  const h = host();
  const model = { role: 'workerDeepSeekFlash', provider: fauxProvider().provider.id, id: 'capture', configRevision: 'current-service-config' };
  h.experience!.capture = async (_bound, _runId, gate) => {
    const answer = await gate({ system: 'Distill facts', user: 'facade' }, new AbortController().signal);
    assert.ok(answer && 'text' in answer);
    assert.equal(answer.model, model.provider + '/capture');
    return { ok: true, value: receipt };
  };
  const runtime = await open([createExtension(h, { modelRoles: { workerDeepSeekFlash: model } })]);
  try {
    await runtime.root.commit(async tx => {
      const roles = (await tx.doc(ModelRoles, runtime.root.id)).roles;
      roles.workerFast = { role: 'workerFast', provider: model.provider, id: 'parent', configRevision: 'old-config' };
      roles.workerDeepSeekFlash = { ...model, id: 'parent', configRevision: 'old-config' };
    }, ctx);
    runtime.faux.setResponses([(_context, options, _state, selected) => {
      assert.equal(selected.id, 'capture');
      assert.equal(options?.reasoning, undefined);
      assert.equal(options?.maxTokens, 1200);
      return fauxAssistantMessage('{"entries":[]}');
    }]);
    await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
    const deadline = Date.now() + 3000;
    while (!(await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture) {
      assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual((await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.model, model);
  } finally { await runtime.close(); }
});

it('restart after a host capture effect reuses the observer and store receipt instead of duplicating entries', { timeout: 5000 }, async () => {
  const storage = new class extends MemoryStorage { override async close() {} }();
  const h = host(); let effects = 0; let saved = false; let started!: () => void;
  const effect = new Promise<void>(resolve => { started = resolve; });
  h.experience!.capture = async bound => {
    if (saved) return { ok: true, value: receipt };
    saved = true; effects++; started();
    await new Promise<void>((_resolve, reject) => {
      const abort = () => reject(bound.signal?.reason ?? new Error('process stopped before Durable document commit'));
      bound.signal?.addEventListener('abort', abort, { once: true });
      if (bound.signal?.aborted) abort();
    });
    throw new Error('unreachable');
  };
  const runtime = await open([createExtension(h)], undefined, undefined, storage);
  const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
  await effect;
  await runtime.close();
  const reopened = await Harness.open(storage, { registry: runtime.registry, models: runtime.models }, ctx);
  try {
    assert.equal(await startExperienceRun(h, reopened, runtime.root.id, 'run', ctx), id);
    const settled = await reopened.waitForTask(id as never, ctx);
    assert.equal(settled.state.outcome.status, 'completed'); assert.equal(effects, 1);
    const doc = await reopened.snapshot(ExperienceState, runtime.root.id, ctx);
    assert.equal(doc?.runs.run?.capture?.state, 'captured');
  } finally { await reopened.close(ctx); }
});

it('a pending store receipt after interruption keeps the observer live until the store permits recovery', { timeout: 5000 }, async () => {
  const h = host(); let attempts = 0;
  h.experience!.capture = async () => ({ ok: true, value: ++attempts === 1 ? { ...receipt, state: 'pending' } : receipt });
  const runtime = await open([createExtension(h)]);
  try {
    const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
    const settled = await runtime.harness.waitForTask(id as never, ctx);
    assert.equal(settled.state.outcome.status, 'completed'); assert.equal(attempts, 2);
    assert.equal((await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture?.state, 'captured');
  } finally { await runtime.close(); }
});

it('an observer waits for terminal facts while ordinary conversation idle remains immediate', { timeout: 5000 }, async () => {
  const h = host(); let terminal = false; let captures = 0;
  h.experience!.run = async () => ({ ok: true, value: { runId: 'run', phase: terminal ? 'terminal' : 'running', intent: 'facade' } });
  h.experience!.capture = async () => { captures++; return { ok: true, value: receipt }; };
  const runtime = await open([createExtension(h)]);
  try {
    const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
    await runtime.root.waitForIdle(ctx); assert.equal(captures, 0);
    terminal = true;
    const settled = await runtime.harness.waitForTask(id as never, ctx);
    assert.equal(settled.state.outcome.status, 'completed'); assert.equal(captures, 1);
  } finally { await runtime.close(); }
});


for (const reason of ['timeout', 'gate_failed', 'aborted']) {
  it(`transient ${reason} capture remains live until the store returns success`, { timeout: 5000 }, async () => {
    const h = host(); let attempts = 0;
    h.experience!.capture = async () => ({ ok: true, value: ++attempts === 1 ? { ...receipt, state: 'fallback', reason, attempts: 1 } : { ...receipt, attempts: 2 } });
    const runtime = await open([createExtension(h)]);
    try {
      const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
      const settled = await runtime.harness.waitForTask(id as never, ctx);
      assert.equal(settled.state.outcome.status, 'completed'); assert.equal(attempts, 2);
      assert.equal((await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture?.state, 'captured');
    } finally { await runtime.close(); }
  });
}
for (const [reason, attempts] of [['timeout', 2], ['gate_failed', 2], ['aborted', 2], ['gate_unavailable', 1], ['low_confidence', 1], ['invalid_answer', 1]] as const) {
  it(`capture completes for ${reason} at attempt ${attempts} without exceeding the store retry policy`, async () => {
    const h = host(); let calls = 0;
    h.experience!.capture = async () => { calls++; return { ok: true, value: { ...receipt, state: 'fallback', reason, attempts } }; };
    const runtime = await open([createExtension(h)]);
    try {
      const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
      await runtime.harness.waitForTask(id as never, ctx); assert.equal(calls, 1);
      assert.equal((await runtime.harness.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture?.state, 'fallback');
    } finally { await runtime.close(); }
  });
}


it('a transient fallback resumes after restart with the same observer and remaining store attempt', { timeout: 5000 }, async () => {
  const storage = new class extends MemoryStorage { override async close() {} }();
  const h = host(); let attempts = 0;
  let captured!: () => void;
  const first = new Promise<void>(resolve => { captured = resolve; });
  h.experience!.capture = async () => {
    attempts++;
    if (attempts === 1) { captured(); return { ok: true, value: { ...receipt, state: 'fallback', reason: 'timeout', attempts: 1 } }; }
    return { ok: true, value: { ...receipt, attempts: 2 } };
  };
  const runtime = await open([createExtension(h)], undefined, undefined, storage);
  const id = await startExperienceRun(h, runtime.harness, runtime.root.id, 'run', ctx);
  await first; await new Promise(resolve => setTimeout(resolve, 100));
  assert.notEqual((await runtime.harness.getTask(id as never, ctx))?.state.status, 'terminal');
  await runtime.close();
  const reopened = await Harness.open(storage, { registry: runtime.registry, models: runtime.models }, ctx);
  try {
    assert.equal(await startExperienceRun(h, reopened, runtime.root.id, 'run', ctx), id);
    const settled = await reopened.waitForTask(id as never, ctx);
    assert.equal(settled.state.outcome.status, 'completed'); assert.equal(attempts, 2);
    assert.equal((await reopened.snapshot(ExperienceState, runtime.root.id, ctx))?.runs.run?.capture?.state, 'captured');
  } finally { await reopened.close(ctx); }
});
