// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyModelFailure, decideRecovery, waitForRecovery, type RecoveryFacts } from '../src/workflow-recovery.js';
const budget = { attempts: 0, transports: 0, stalls: 0, progress: 0, normalAttempts: 0 };
const facts: RecoveryFacts = { phase: 'running', stopped: 'stop', cancelled: false, shuttingDown: false, complete: false, unsafe: false, completionRejected: false, repairableCompletion: false, verifiedProgress: 0 };
test('only classified transient transport errors are recoverable', () => {
  for (const text of ['WebSocket closed 1006', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'network timeout']) assert.equal(classifyModelFailure('error', text), 'transport');
  for (const [reason, text, result] of [['error','401 network timeout','auth'],['error','quota WebSocket closed 1006','quota'],['error','invalid request','request'],['length','','length'],['aborted','ETIMEDOUT','aborted'],['error','oops','unknown']]) assert.equal(classifyModelFailure(reason,text),result);
  assert.equal(classifyModelFailure('stop','WebSocket closed 1006'),undefined);
});
test('all hard boundaries prevent recovery even for transport failures', () => {
  for (const override of [{cancelled:true},{shuttingDown:true},{complete:true},{unsafe:true},{phase:'waiting_input'},{phase:'recovery_required'},{completionRejected:true},{failure:'authentication' as const}])
    assert.deepEqual(decideRecovery(budget,{...facts,failure:'transport',...override}),{kind:'stop',reason:'blocked'});
});
test('transport delays and shared budget are bounded without resetting stagnant progress', () => {
  const first=decideRecovery({...budget,stalls:1,normalAttempts:1},{...facts,failure:'transport'});assert.equal(first.kind,'continue');if(first.kind!=='continue')return;
  assert.equal(first.delayMs,2000);assert.equal(first.budget.stalls,1);
  const second=decideRecovery(first.budget,{...facts,failure:'transport'});assert.equal(second.kind,'continue');if(second.kind!=='continue')return;
  assert.equal(second.delayMs,5000);assert.deepEqual(decideRecovery(second.budget,{...facts,failure:'transport'}),{kind:'stop',reason:'transport'});
  assert.deepEqual(decideRecovery({...budget,attempts:8},{...facts,failure:'transport'}),{kind:'stop',reason:'total'});
});
test('normal and repair continuations stop after two stagnant attempts', () => {
  let next=budget;
  for(let i=0;i<2;i++){const d=decideRecovery(next,{...facts,completionRejected:true,repairableCompletion:true});assert.equal(d.kind,'continue');if(d.kind==='continue')next=d.budget;}
  assert.deepEqual(decideRecovery(next,facts),{kind:'stop',reason:'stalled'});
  const progress=decideRecovery(next,{...facts,verifiedProgress:1});assert.equal(progress.kind,'continue');if(progress.kind==='continue')assert.equal(progress.budget.stalls,0);
});
test('persisted admission stays charged and waiting observes cancellation', async () => {
  const d=decideRecovery(budget,{...facts,failure:'transport'});assert.equal(d.kind,'continue');if(d.kind!=='continue')return;
  const restored=JSON.parse(JSON.stringify(d.budget));assert.equal(restored.attempts,1);
  assert.equal(await waitForRecovery(5000,()=>true),false);assert.equal(await waitForRecovery(0,()=>false),true);
});

test('seeded provider casing, punctuation and nested transport messages preserve auth/quota and never retry', () => {
  let seed = 4219;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 160; i++) {
    for (const [source, expected] of [['usage limit has been reached', 'quota'], ['usage limit reached', 'quota'], ['quota exceeded', 'quota'], ['insufficient_quota', 'quota'], ['refresh_token_reused', 'auth'], ['invalid_grant', 'auth'], ['401', 'auth']] as const) {
      const message = JSON.stringify({ error: { message: [...source].map(c => random() < .5 ? c.toUpperCase() : c).join(''), cause: 'ECONNRESET: network timeout!' } });
      assert.equal(classifyModelFailure('error', message), expected, message);
      assert.equal(decideRecovery(budget, { ...facts, failure: classifyModelFailure('error', message) }).kind, 'stop');
    }
  }
});

test('seeded collector permutations preserve every unmet condition; success iff empty; exceptions escape', async () => {
  const { completionReport } = await import('../src/workflow-recovery.js');
  let seed = 3907;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const kinds = ['plan', 'visual', 'delivery', 'quality', 'worker', 'execution'] as const;
  for (let i = 0; i < 120; i++) {
    const entries = kinds.flatMap(kind => Array.from({ length: Math.floor(random() * 20) }, (_, n) => ({ id: kind + ':' + n, kind, code: kind + '_required', message: kind, next: { tool: 'check', hint: 'Check ' + kind } })));
    const collectors = kinds.map(kind => () => entries.filter(e => e.kind === kind));
    const expected = completionReport(i, collectors);
    for (let j = collectors.length - 1; j > 0; j--) { const k = Math.floor(random() * (j + 1)); [collectors[j], collectors[k]] = [collectors[k]!, collectors[j]!]; }
    assert.deepEqual(completionReport(i, collectors), expected);
    assert.equal(expected.status === 'verified', entries.length === 0);
    const all = [...expected.unmet];
    for (let cursor = expected.nextCursor; cursor;) { const page = completionReport(i, collectors, Number(cursor)); all.push(...page.unmet); cursor = page.nextCursor; }
    assert.deepEqual(new Set(all.map(e => e.id)), new Set(entries.map(e => e.id)));
  }
  assert.equal(completionReport(1, []).status, 'verified');
  assert.throws(() => completionReport(1, [() => { throw new Error('evaluator failed'); }]), /evaluator failed/);
});
