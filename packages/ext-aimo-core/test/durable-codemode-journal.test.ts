// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { createSession } from '@earendil-works/pi-durable';
import type { LedgerExecution } from '@aimo/host-api';
import { createCodemodeTool, CodemodeCalls } from '../src/codemode/index.js';
import { CallJournal } from '../src/codemode/journal.js';
import { BACKGROUND_CONTEXT, executeArgs, fixture, textContent } from './durable-codemode-helpers.js';

it('P36: throw-after-write retains ledger identity and journal even when the tool throws after admission', async () => {
  const f = await fixture();
  const execute = f.registrations[4]!.execute;
  f.registrations[4]!.execute = async (args, api, context) => {
    const journal = await f.journal();
    assert.equal(journal.attempts[0]!.identityKey, `identity:${api.callId}`);
    await execute(args, api, context);
    throw new Error('after admission');
  };
  const result = await f.run(`await tools.aimo_execute(${JSON.stringify(executeArgs)}); throw new Error('script threw');`);
  assert.equal(result.isError, true);
  const journal = await f.journal();
  assert.equal(journal.attempts[0]!.state, 'error');
  assert.equal(journal.attempts[0]!.executionId, 'execution-1');
  assert.equal(f.ledger.size, 1);
  assert.match(textContent(result), /execution-1/);
  assert.deepEqual(JSON.parse(f.files.get(journal.journalPath)!), journal);
});

it('P36: parallel writes followed by script failure agree with the ledger and second starts never run', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 12 }), fc.boolean(), async (count, fail) => {
    const f = await fixture();
    const code = `await Promise.all(Array.from({length:${count}}, () => tools.aimo_execute(${JSON.stringify(executeArgs)}))); ${fail ? 'throw new Error("after writes");' : 'text("done");'}`;
    const result = await f.run(code);
    assert.equal(result.isError, fail);
    const journal = await f.journal();
    assert.equal(journal.attempts.length, count);
    assert.equal(f.ledger.size, count);
    for (const attempt of journal.attempts) {
      assert.equal(f.ledger.get(attempt.identityKey!)!.executionId, attempt.executionId);
      assert.equal(attempt.state, 'ok');
    }
    const again = await f.run('await tools.write({path:"must-not-run"});');
    assert.equal(again.isError, true);
    assert.equal(f.runs.length, count);
    assert.equal((await f.journal()).state, 'interrupted');
    await f.session.close(BACKGROUND_CONTEXT);
  }), { seed: 3602, numRuns: 12 });
});

it('P36: duplicate identity returns the existing execution and preserves admission accounting', async () => {
  const f = await fixture();
  f.tools.identityKey = () => 'duplicate';
  f.registrations[4]!.execute = async (_args, api) => {
    const existed = f.ledger.has('duplicate');
    f.ledger.set('duplicate', { executionId: 'same-execution', identityKey: 'duplicate' } as LedgerExecution);
    return { output: [{ type: 'text', text: JSON.stringify({ executionId: 'same-execution', status: existed ? 'existing' : 'admitted', identityKey: 'duplicate' }) }] };
  };
  const result = await f.run(`text(await Promise.all([tools.aimo_execute(${JSON.stringify(executeArgs)}), tools.aimo_execute(${JSON.stringify(executeArgs)})]));`);
  assert.equal(result.isError, false);
  assert.equal(f.ledger.size, 1);
  assert.deepEqual((await f.journal()).attempts.map(attempt => attempt.executionId), ['same-execution', 'same-execution']);
  assert.match(textContent(result), /existing/);
});

it('P36: simulated restart at each committed boundary recovers without running the script', async () => {
  for (const boundary of ['start', 'queued', 'running', 'identity', 'admitted', 'settled'] as const) {
    const f = await fixture();
    const journal = new CallJournal(f.api, BACKGROUND_CONTEXT);
    assert.equal(await journal.start('await tools.aimo_execute({});'), true);
    if (boundary !== 'start') {
      const attempt = await journal.reserve('aimo_execute', executeArgs);
      if (boundary !== 'queued') await journal.update(attempt.ordinal, { state: 'running' });
      if (['identity', 'admitted', 'settled'].includes(boundary)) await journal.update(attempt.ordinal, { identityKey: 'crash-key' });
      if (['admitted', 'settled'].includes(boundary)) f.ledger.set('crash-key', { executionId: 'crash-execution', identityKey: 'crash-key' } as LedgerExecution);
      if (boundary === 'settled') await journal.update(attempt.ordinal, { state: 'ok', executionId: 'crash-execution' });
    }
    f.storage.close = async () => {};
    await f.session.close(BACKGROUND_CONTEXT);
    const reopened = createSession(f.storage);
    try {
      const result = await createCodemodeTool(f.host, f.tools).execute({ code: 'await tools.read({path:"never"});' }, {
        ...f.api, commit: reopened.commit.bind(reopened), snapshot: reopened.snapshot.bind(reopened),
      }, BACKGROUND_CONTEXT);
      assert.equal(result.isError, true);
      assert.equal(f.runs.length, 0);
      const record = (await reopened.snapshot(CodemodeCalls, f.conversation.id, BACKGROUND_CONTEXT))!.calls.outer!;
      assert.equal(record.state, 'interrupted');
      assert.ok(record.attempts.every(attempt => !['queued', 'running'].includes(attempt.state)));
      if (['admitted', 'settled'].includes(boundary)) assert.equal(record.attempts[0]!.executionId, 'crash-execution');
      assert.deepEqual(JSON.parse(f.files.get(record.journalPath)!), record);
    } finally {
      await reopened.close(BACKGROUND_CONTEXT);
    }
  }
});

it('P36/P37: unawaited admitted writes and queued calls are cancelled and retained', async () => {
  const f = await fixture();
  let admittedResolve!: () => void;
  const admitted = new Promise<void>(resolve => { admittedResolve = resolve; });
  const execute = f.registrations[4]!.execute;
  f.registrations[4]!.execute = async (args, api, context) => {
    await execute(args, api, context);
    admittedResolve();
    return new Promise(() => {});
  };
  f.registrations[0]!.execute = async () => { await admitted; return { output: [{ type: 'text', text: 'admitted' }] }; };
  const result = await f.run(`tools.aimo_execute(${JSON.stringify(executeArgs)}); await tools.read({path:'barrier'});`);
  assert.equal(result.isError, false);
  const record = await f.journal();
  assert.deepEqual(record.attempts.map(attempt => attempt.state), ['cancelled', 'ok']);
  assert.equal(record.attempts[0]!.executionId, 'execution-1');
  assert.equal(f.ledger.size, 1);
});

it('P36: the admission path refuses a reused identity with different arguments', async () => {
  const f = await fixture();
  f.tools.identityKey = () => 'reused';
  f.registrations[4]!.execute = async args => {
    const digest = JSON.stringify(args);
    const previous = f.ledger.get('reused');
    if (previous && previous.commandDigest !== digest) {
      return { isError: true, output: [{ type: 'text', text: 'identity_conflict: different arguments' }] };
    }
    f.ledger.set('reused', { executionId: 'one-execution', identityKey: 'reused', commandDigest: digest } as LedgerExecution);
    return { output: [{ type: 'text', text: JSON.stringify({ executionId: 'one-execution', identityKey: 'reused' }) }] };
  };
  const changed = { ...executeArgs, targetRef: 'other-target' };
  const result = await f.run(`await tools.aimo_execute(${JSON.stringify(executeArgs)}); await tools.aimo_execute(${JSON.stringify(changed)});`);
  assert.equal(result.isError, true);
  assert.match(textContent(result), /identity_conflict/);
  assert.equal(f.ledger.size, 1);
  const attempts = (await f.journal()).attempts;
  assert.deepEqual(attempts.map(attempt => attempt.state), ['ok', 'error']);
  assert.notEqual(attempts[0]!.argumentDigest, attempts[1]!.argumentDigest);
});

it('P36: even prototype-named call identities retain their started marker', async () => {
  const f = await fixture();
  assert.equal((await f.run('text("once");', '__proto__')).isError, false);
  assert.equal((await f.run('await tools.write({path:"never"});', '__proto__')).isError, true);
  assert.equal(f.runs.length, 0);
  assert.equal((await f.journal('__proto__')).state, 'interrupted');
});
