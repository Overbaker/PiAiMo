// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Auth } from '../src/auth.js';
import { Store } from '../src/store.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { RuntimeCutover } from '../src/durable/conversations-cutover.js';
import { fixture } from './durable-conversations-fixture.js';
import type { AiMoSessionService } from '../src/sessions.js';

function state(store: Store) {
  return JSON.stringify({ records: store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(),
    metadata: store.db.prepare('SELECT * FROM durable_conversations ORDER BY conversation_id').all(),
    settings: store.db.prepare('SELECT * FROM durable_project_settings ORDER BY project_id').all(),
    barrier: store.db.prepare('SELECT * FROM durable_cutover ORDER BY project_id').all() });
}

test('D14: barrier dry run on a temporary copy of a synthetic database is read-only and invokes no ports', async () => {
  const f = await fixture();
  const copy = mkdtempSync(join(import.meta.dirname, '.durable-r-copy-'));
  let store: Store | undefined;
  try {
    const old = f.legacy({ title: 'Old', runtime: 'legacy-0.85' });
    f.service.store.put('run', 'active', { projectId: f.project.projectId, run: { runId: 'active', conversationId: old.conversationId, phase: 'running' } });
    f.service.store.put('execution', 'in-flight', { submit: { conversationId: old.conversationId }, snapshot: { outcome: 'unknown' }, cancelRequested: false });
    f.service.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    // The owner's lock file is left out: copying it from this process would drop this process's lock (POSIX), and
    // the copy takes its own lock anyway. The PID file names this process, which the copy recognizes as itself.
    cpSync(f.directory, copy, { recursive: true, filter: source => !source.endsWith('owner-lock.sqlite') });
    store = new Store(copy);
    const auth = new Auth(store, [...f.service.auth.accounts]);
    const conversations = new DurableConversations({ store, auth } as AiMoSessionService, f.ports);
    const barrier = new RuntimeCutover(conversations, {
      async abortLegacyRun() { throw new Error('Dry run must not abort'); },
      async closeLegacyQuestions() { throw new Error('Dry run must not close questions'); },
    });
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const beforeBytes = readFileSync(store.databasePath);
    const before = state(store);
    const original = stateWithNoBarrier(f.service.store);
    const result = await barrier.run(f.actor, f.project.projectId, { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.conversationIds, [old.conversationId]);
    assert.deepEqual(result.runIds, ['active']);
    assert.equal(state(store), before);
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.deepEqual(readFileSync(store.databasePath), beforeBytes);
    assert.equal(stateWithNoBarrier(f.service.store), original);
  } finally { store?.close(); rmSync(copy, { recursive: true, force: true }); await f.close(); }
});

function stateWithNoBarrier(store: Store) {
  return JSON.stringify(store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
}

test('D14: the resumable barrier drains model work, closes questions, freezes old conversations and changes future defaults, preserving executions', async () => {
  const f = await fixture();
  try {
    const old = f.legacy({ title: 'Old', runtime: 'legacy-0.85' });
    f.service.store.put('run', 'active', { projectId: f.project.projectId, run: { runId: 'active', conversationId: old.conversationId, phase: 'running' } });
    const execution = { submit: { conversationId: old.conversationId }, snapshot: { outcome: 'unknown' }, cancelRequested: false };
    f.service.store.put('execution', 'in-flight', execution);
    const calls: string[] = [];
    let interrupt = true;
    let explicitId = '';
    const ports = {
      async abortLegacyRun(runId: string, reason: string) {
        assert.equal(reason, 'runtime cutover');
        assert.equal(f.http.durable.settings.read(f.project.projectId).barrier, 'draining');
        assert.throws(() => f.http.durable.authorize(f.actor, old.conversationId, true), /cannot execute/);
        const implicit = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Implicit Durable' });
        assert.equal(implicit.runtime, 'durable-1');
        explicitId = implicit.conversationId;
        await assert.rejects(f.http.durable.create(f.actor, f.project.projectId, { title: 'Explicit legacy', runtime: 'legacy-0.85' }), /Durable runtime/);
        assert.doesNotThrow(() => f.http.durable.authorize(f.actor, explicitId, true));
        calls.push('abort:' + runId);
      },
      async closeLegacyQuestions(conversationId: string, status: string) {
        assert.equal(status, 'frozen');
        if (interrupt) { interrupt = false; throw new Error('interrupted'); }
        calls.push('questions:' + conversationId);
      },
    };
    const barrier = new RuntimeCutover(f.http.durable, ports);
    await assert.rejects(barrier.run(f.actor, f.project.projectId), /interrupted/);
    assert.equal(f.http.durable.settings.read(f.project.projectId).barrier, 'draining');
    const restarted = new RuntimeCutover(f.http.durable, ports);
    const result = await restarted.run(f.actor, f.project.projectId);
    assert.equal(result.status, 'complete');
    assert.deepEqual(calls, ['abort:active', 'questions:' + old.conversationId]);
    assert.equal(f.http.durable.metadata.read(old.conversationId).frozen, true);
    assert.equal(f.http.durable.metadata.read(explicitId).frozen, false);
    assert.deepEqual(f.service.store.get('execution', 'in-flight'), execution);
    const next = await f.http.durable.create(f.actor, f.project.projectId, { title: 'New' });
    assert.equal(next.runtime, 'durable-1');
    restarted.rollback(f.actor, f.project.projectId);
    assert.equal(f.http.durable.metadata.read(next.conversationId).frozen, false);
    assert.equal(f.http.durable.metadata.read(old.conversationId).frozen, true);
    assert.equal((await f.http.durable.create(f.actor, f.project.projectId, { title: 'After rollback' })).runtime, 'durable-1');
  } finally { await f.close(); }
});

test('D14: explicitly admitted Durable conversations are stopped before a barrier freezes them', async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Pilot', runtime: 'durable-1' });
    f.ports.runtimeStart.stop = async () => {
      assert.equal(f.http.durable.metadata.read(conversation.conversationId).frozen, false);
      f.calls.push('stop');
    };
    const barrier = new RuntimeCutover(f.http.durable, {
      async abortLegacyRun() { throw new Error('No legacy runs'); }, async closeLegacyQuestions() { throw new Error('No legacy questions'); },
    });
    await barrier.run(f.actor, f.project.projectId);
    assert.equal(f.calls.at(-1), 'stop');
    assert.equal(f.http.durable.metadata.read(conversation.conversationId).frozen, true);
    const calls = [...f.calls];
    await barrier.run(f.actor, f.project.projectId);
    assert.deepEqual(f.calls, calls);
  } finally { await f.close(); }
});

test('D14: live cutover refuses missing Durable integration before changing project or conversation state', async () => {
  const f = await fixture();
  try {
    const old = f.legacy({ title: 'Legacy', runtime: 'legacy-0.85' });
    const conversations = new DurableConversations(f.service);
    const barrier = new RuntimeCutover(conversations, {
      async abortLegacyRun() { throw new Error('Must not abort'); }, async closeLegacyQuestions() { throw new Error('Must not close'); },
    });
    const before = state(f.service.store);
    await assert.rejects(barrier.run(f.actor, f.project.projectId), /not configured/);
    assert.equal(state(f.service.store), before);
    assert.equal(conversations.metadata.read(old.conversationId).frozen, false);
  } finally { await f.close(); }
});

for (const boundary of ['abortLegacyRun', 'closeLegacyQuestions', 'stopDurable'] as const) test(`cutover.${boundary}: membership revoked during the await prevents the next checkpoint or freeze`, async () => {
  const f = await fixture();
  let resume!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const wait = async () => { entered(); await paused; };
  try {
    const conversation = boundary === 'stopDurable' ? await f.http.durable.create(f.actor, f.project.projectId, { title: 'Cutover race' }) : f.legacy({ title: 'Cutover race' });
    if (boundary === 'abortLegacyRun') f.service.store.put('run', 'cutover-active', { projectId: f.project.projectId, run: { runId: 'cutover-active', conversationId: conversation.conversationId, phase: 'running' } });
    if (boundary === 'stopDurable') f.ports.runtimeStart.stop = wait;
    const barrier = new RuntimeCutover(f.http.durable, { abortLegacyRun: boundary === 'abortLegacyRun' ? wait : async () => {},
      closeLegacyQuestions: boundary === 'closeLegacyQuestions' ? wait : async () => {} });
    const pending = barrier.run(f.actor, f.project.projectId);
    const settled = pending.then(() => false, () => true);
    await Promise.race([reached, settled.then(() => { throw new Error('Did not reach cutover await'); })]);
    f.service.store.delete('membership', f.actor.principalId + ':' + f.project.projectId);
    const before = state(f.service.store);
    resume();
    assert.equal(await settled, true);
    assert.equal(state(f.service.store), before);
    assert.equal(f.http.durable.metadata.read(conversation.conversationId).frozen, false);
  } finally { resume?.(); await f.close(); }
});
