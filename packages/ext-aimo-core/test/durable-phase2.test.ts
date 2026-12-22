// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { CallIdentity, LedgerExecution } from '@aimo/host-api';
import { createAimoCore, IdentityDoc, aimoDocuments, CodemodeCalls, CodemodeStore } from '../src/index.js';
import { CallJournal } from '../src/codemode/journal.js';
import { abortContext, BACKGROUND_CONTEXT, executeArgs, fixture } from './durable-codemode-helpers.js';

it('core admission and recovery share exactly one identity across the missing journal executionId boundary', async () => {
  const f = await fixture();
  const prepared: CallIdentity[] = [];
  f.host.admission = {
    prepare: async (_context, identity, input) => {
      prepared.push(identity);
      assert.deepEqual(identity, { taskId: '10', callId: 'outer#1' });
      return { ok: true, value: { input, identity, identityKey: JSON.stringify(identity), commandDigest: 'digest', normalizedCommand: null } };
    },
    admit: async (_context, intent) => {
      f.ledger.set(intent.identityKey, { executionId: 'admitted-before-crash', identityKey: intent.identityKey } as LedgerExecution);
      assert.equal((await f.journal()).attempts[0]!.executionId, undefined);
      throw new Error('crash after admission');
    },
  };
  await f.session.commit(async tx => {
    Object.assign(await tx.doc(IdentityDoc, f.conversation.id), { tenant: 'tenant', principalId: 'parent', projectId: 'project', conversationId: String(f.conversation.id) });
  }, BACKGROUND_CONTEXT);
  const core = createAimoCore(f.host, { codingTools: f.registrations.slice(0, 4) });
  const codemode = core.tools!.find(tool => tool.name === 'codemode')!;
  try {
    const result = await codemode.execute({ code: `await tools.aimo_execute(${JSON.stringify(executeArgs)});` }, f.api, BACKGROUND_CONTEXT);
    assert.equal(result.isError, true);
    assert.deepEqual(prepared[0], prepared[1]);
    assert.equal((await f.journal()).attempts[0]!.executionId, 'admitted-before-crash');
    const recovered = await codemode.execute({ code: 'throw new Error("must not rerun")' }, f.api, BACKGROUND_CONTEXT);
    const summary = JSON.parse(recovered.output!.find(block => block.type === 'text')!.text);
    assert.equal(summary.executions[0].executionId, 'admitted-before-crash');
    assert.equal(prepared.length, 2);
    assert.equal(f.ledger.size, 1);
  } finally { await f.session.close(BACKGROUND_CONTEXT); }
});

it('codemode reuses a single environment for all inner calls and releases it on success and failure', async () => {
  for (const mode of ['new', 'failed', 'provided'] as const) {
    const f = await fixture();
    const { createCodemodeTool } = await import('../src/codemode/index.js');
    try {
      const api = mode === 'provided' ? { ...f.api, env: f.environment } : f.api;
      await createCodemodeTool(f.host, f.tools).execute({
        code: `await Promise.all(['a','b','c'].map(path => tools.read({path}))); ${mode === 'failed' ? 'throw new Error("fail")' : ''}`,
      }, api, BACKGROUND_CONTEXT);
      assert.equal(f.environmentContexts.length, mode === 'provided' ? 0 : 1);
      assert.equal(f.runs.length, 3);
      assert.ok(f.runs.every(run => run.api.env === f.runs[0]!.api.env));
      if (mode === 'provided') assert.equal(f.runs[0]!.api.env, f.environment);
      assert.equal(f.cleanups, 1);
    } finally { await f.session.close(BACKGROUND_CONTEXT); }
  }
});

it('setup cancellation settles the journal without waiting for host context or environment acquisition', { timeout: 5000 }, async () => {
  for (const stage of ['identity', 'environment', 'failed-environment'] as const) {
    const f = await fixture();
    const controller = new AbortController();
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    if (stage === 'identity') f.tools.hostContext = () => { entered(); return new Promise(() => {}); };
    else f.host.environment = async context => {
      assert.equal(context.signal, controller.signal);
      entered();
      if (stage === 'failed-environment') return { ok: false, error: { code: 'sandbox', message: 'setup failed' } };
      return new Promise(() => {});
    };
    try {
      const pending = f.run('text("never")', 'outer', abortContext(controller.signal));
      await ready;
      if (stage !== 'failed-environment') controller.abort(new Error('stop setup'));
      assert.equal((await pending).isError, true);
      assert.equal((await f.journal()).state, 'error');
      assert.equal(f.runs.length, 0);
      assert.equal(f.cleanups, 0);
    } finally { await f.session.close(BACKGROUND_CONTEXT); }
  }
});

it('late environment acquisition after cancellation is cleaned up', { timeout: 5000 }, async () => {
  const f = await fixture();
  const controller = new AbortController();
  let resolve!: (result: Awaited<ReturnType<typeof f.host.environment>>) => void;
  let entered!: () => void;
  const ready = new Promise<void>(value => { entered = value; });
  f.host.environment = () => { entered(); return new Promise(value => { resolve = value; }); };
  try {
    const pending = f.run('text("never")', 'outer', abortContext(controller.signal));
    await ready;
    controller.abort(new Error('stop'));
    await pending;
    resolve({ ok: true, value: f.environment });
    await new Promise<void>(value => setImmediate(value));
    assert.equal(f.cleanups, 1);
  } finally { await f.session.close(BACKGROUND_CONTEXT); }
});

it('settlement batches all recovered execution ids and state transitions into one commit', async () => {
  const f = await fixture();
  let commits = 0;
  const journal = new CallJournal({ ...f.api, commit: async (...args) => { commits++; return f.api.commit(...args); } }, BACKGROUND_CONTEXT);
  try {
    await journal.start('script');
    for (let index = 0; index < 64; index++) {
      const attempt = await journal.reserve('aimo_execute', executeArgs);
      const identityKey = `identity-${index}`;
      await journal.update(attempt.ordinal, { state: 'running', identityKey, diagnostics: 'diagnostic '.repeat(500) });
      f.ledger.set(identityKey, { executionId: `execution-${index}`, identityKey } as LedgerExecution);
    }
    const before = commits;
    const record = await journal.settle(f.host, await f.tools.hostContext(f.api, BACKGROUND_CONTEXT), 'interrupted');
    assert.equal(commits - before, 1);
    assert.ok(record.attempts.every(attempt => attempt.state === 'cancelled' && attempt.executionId));
    const recovery = await f.run('text("must not rerun")');
    const summary = JSON.parse(recovery.output![0]!.type === 'text' ? recovery.output![0]!.text : '');
    assert.ok(JSON.stringify(summary).length <= 2000);
    assert.equal(summary.executions.length + summary.executionsOmitted, 64);
    assert.equal(summary.lastAttempts.length + summary.attemptsOmitted, 64);
    assert.deepEqual(JSON.parse(f.files.get(summary.journalPath)!), await f.journal());
    assert.equal(summary.counts.cancelled, 64);
    assert.equal(summary.diagnosticsOmitted, true);
    assert.ok(summary.executions.some((item: { executionId: string }) => item.executionId === 'execution-63'));
  } finally { await f.session.close(BACKGROUND_CONTEXT); }
});

it('public codemode document map uses the exported tokens', () => {
  assert.equal(aimoDocuments['aimo.codemode_calls'], CodemodeCalls);
  assert.equal(aimoDocuments['aimo.codemode_store'], CodemodeStore);
});

it('a provided environment is released when host-context setup fails', async () => {
  const f = await fixture();
  f.tools.hostContext = () => { throw new Error('no context'); };
  try {
    const result = await f.run('text("never")', 'outer');
    assert.equal(result.isError, true);
    assert.equal(f.cleanups, 0);
    const { createCodemodeTool } = await import('../src/codemode/index.js');
    await createCodemodeTool(f.host, f.tools).execute({ code: 'text("never")' }, { ...f.api, callId: 'provided', env: f.environment }, BACKGROUND_CONTEXT);
    assert.equal(f.cleanups, 1);
  } finally { await f.session.close(BACKGROUND_CONTEXT); }
});

it('a cleanup failure keeps the journal summary and adds a diagnostic', async () => {
  const f = await fixture();
  const environment = { ...f.environment, cleanup: async () => { throw new Error('cleanup broke'); } };
  try {
    const { createCodemodeTool } = await import('../src/codemode/index.js');
    const result = await createCodemodeTool(f.host, f.tools).execute({ code: 'text("done")' }, { ...f.api, env: environment }, BACKGROUND_CONTEXT);
    assert.equal(result.isError, false);
    assert.match(JSON.stringify(result.output), /done/);
    assert.ok(result.diagnostics?.some(diagnostic => diagnostic.code === 'cleanup'));
  } finally { await f.session.close(BACKGROUND_CONTEXT); }
});
