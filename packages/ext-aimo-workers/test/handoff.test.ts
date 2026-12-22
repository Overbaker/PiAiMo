// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fauxAssistantMessage, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { dependencyHandoff, HANDOFF_TEXT_BYTES, type DependencyResult } from '../src/handoff.js';
import { WorkerResults } from '../src/documents.js';
import { fixture, context, packageOf } from './support.js';

const model: DependencyResult['model'] = { role: 'workerFast', provider: 'test', id: 'fast', configRevision: '1', model: { provider: 'test', modelId: 'fast' } };
const result: DependencyResult = { supervisorId: 10, packageId: 'a', runId: 'run-1', state: 'completed', text: 'Exact result 文本', model };
const input = { supervisorId: 10, run: 'run-1', taskIds: [11], packageIds: ['a'] };
test('handoff preserves full successful reports and exact task/package/model provenance', () => {
  assert.deepEqual(dependencyHandoff(input, { '11': result }), [{ taskId: 11, packageId: 'a', supervisorId: 10, runId: 'run-1', text: result.text,
    model: { role: 'workerFast', provider: 'test', id: 'fast', configRevision: '1' } }]);
  assert.deepEqual(dependencyHandoff({ ...input, taskIds: [], packageIds: [] }, { '11': result }), []);
});
test('handoff refuses cross-supervisor/run/task/package, incomplete, empty and oversized reports', () => {
  for (const wrong of [{ ...result, supervisorId: 99 }, { ...result, runId: 'other' }, { ...result, packageId: 'other' }, { ...result, state: 'failed' }, { ...result, text: '' }, { ...result, text: '界'.repeat(HANDOFF_TEXT_BYTES) }]) {
    assert.throws(() => dependencyHandoff(input, { '11': wrong }), /worker_dependency_handoff/);
  }
  assert.throws(() => dependencyHandoff(input, { '12': result }), /identity/);
  assert.throws(() => dependencyHandoff({ ...input, taskIds: [11, 11], packageIds: ['a', 'a'] }, { '11': result }), /identity/);
  const taskIds = [11, 12, 13, 14, 15], packageIds = taskIds.map(String);
  assert.throws(() => dependencyHandoff({ ...input, taskIds, packageIds }, Object.fromEntries(taskIds.map(id => [id, { ...result, packageId: String(id), text: 'x'.repeat(HANDOFF_TEXT_BYTES) }]))), /too_large/);
});
test('real Durable A→B handoff needs no parent relay while independent A/C model calls overlap', { timeout: 15000 }, async t => {
  const starts = new Map<string, number>(), ends = new Map<string, number>();
  let open!: () => void;
  const barrier = new Promise<void>(resolve => { open = resolve; });
  const guard = setTimeout(open, 5000);
  let received: unknown;
  const respond: FauxResponseFactory = async transcript => {
    const user = [...transcript.messages].reverse().find(message => message.role === 'user');
    const text = typeof user?.content === 'string' ? user.content : Array.isArray(user?.content) ? user.content.filter(part => part.type === 'text').map(part => 'text' in part ? part.text : '').join('') : '';
    const request = JSON.parse(text);
    const id = String(request.purpose).replace('Do ', '');
    starts.set(id, performance.now());
    if (id === 'a' || id === 'c') {
      if (starts.has('a') && starts.has('c')) open();
      await barrier;
      await new Promise(resolve => setTimeout(resolve, 20));
    } else received = request;
    ends.set(id, performance.now());
    return fauxAssistantMessage(id === 'a' ? 'A result: measured height 4200 mm' : `${id} result`);
  };
  const f = await fixture({ response: [respond, respond, respond] });
  try {
    await f.delegate([packageOf('a'), { ...packageOf('b'), dependsOn: ['a'] }, packageOf('c')]);
    f.harness.resume(); await f.conversation.waitForIdle(context);
    assert.equal(starts.size, 3);
    assert.ok(starts.get('a')! < ends.get('c')! && starts.get('c')! < ends.get('a')!, 'independent model requests must overlap');
    assert.ok(starts.get('b')! >= ends.get('a')!, 'dependent starts after predecessor');
    const payload = received as { dependencyResults: Array<{ packageId: string; text: string; taskId: number }>; inputRefs: unknown[]; scope: unknown[] };
    assert.equal(payload.dependencyResults.length, 1);
    assert.equal(payload.dependencyResults[0]!.packageId, 'a');
    assert.equal(payload.dependencyResults[0]!.text, 'A result: measured height 4200 mm');
    assert.deepEqual(payload.inputRefs, []); assert.deepEqual(payload.scope, packageOf('b').scope);
    const tasks = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
    assert.equal(tasks.length, 3);
    assert.ok(tasks.every(task => task.state.status === 'terminal' && task.state.outcome.status === 'completed'));
    assert.equal(f.faux.state.callCount, 3, 'no parent/reviewer model request');
    const results = await f.harness.snapshot(WorkerResults, f.conversation.id, context);
    assert.equal(results?.tasks[String(payload.dependencyResults[0]!.taskId)]?.packageId, 'a');
    t.diagnostic(JSON.stringify({ modelCalls: 3, parentRelayCalls: 0, heavyReviewerCalls: 0, overlapMs: Math.min(ends.get('a')!, ends.get('c')!) - Math.max(starts.get('a')!, starts.get('c')!), dependentStartAfterAEndMs: starts.get('b')! - ends.get('a')! }));
  } finally { clearTimeout(guard); await f.harness.close(context); }
});

test('oversized predecessor output fails the dependent explicitly without a model call or silent truncation', { timeout: 15000 }, async () => {
  const f = await fixture({ response: [fauxAssistantMessage('x'.repeat(HANDOFF_TEXT_BYTES + 1))] });
  try {
    await f.delegate([packageOf('a'), { ...packageOf('b'), dependsOn: ['a'] }]);
    f.harness.resume(); await f.conversation.waitForIdle(context);
    const tasks = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
    const dependent = tasks.find(task => (task.input as { package: { id: string } }).package.id === 'b')!;
    assert.equal(dependent.state.status, 'terminal');
    if (dependent.state.status !== 'terminal' || dependent.state.outcome.status !== 'failed') assert.fail('dependent must fail');
    assert.equal(dependent.state.outcome.error.message, 'worker_dependency_handoff_too_large');
    assert.equal(f.faux.state.callCount, 1);
  } finally { await f.harness.close(context); }
});
