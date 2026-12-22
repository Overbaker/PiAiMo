// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { WorkflowRunsDoc, scheduleGraph, orderedNodes } from '../src/index.js';
import { context, fixture, frozenOf, nodeOf } from './support.js';
test('D1: generated DAGs freeze edges, persist identities and serialize shared writers', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ target: fc.integer({ min: 0, max: 2 }), writes: fc.boolean(), depends: fc.boolean() }), { minLength: 1, maxLength: 12 }), async shapes => {
    const f = await fixture();
    try {
      const nodes = shapes.map((shape, i) => nodeOf('n' + i, 'target-' + shape.target, shape.writes, shape.depends && i ? ['n' + (i - 1)] : [])), frozen = frozenOf(nodes), original = structuredClone(frozen);
      const id = await f.runtime.start(frozen, 'request'); await f.harness.waitForTask(id as never, context);
      const run = (await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs[frozen.runId]!;
      assert.deepEqual(run.frozen, original); assert.equal(run.state, 'completed'); assert.equal(Object.keys(run.nodes).length, nodes.length);
      for (const node of nodes) { for (const dep of node.dependencies) assert.ok(f.state.finished.indexOf(dep) < f.state.finished.indexOf(node.id)); assert.ok(run.nodes[node.id]!.taskId > id); }
      for (const target of new Set(nodes.map(node => node.target))) {
        const writers = nodes.filter(node => node.target === target && node.effects === 'writes_host');
        for (let i = 1; i < writers.length; i++) assert.ok(run.nodes[writers[i]!.id]!.dependencies.includes(writers[i - 1]!.id));
      }
      assert.equal(f.state.admitted.length, nodes.length); assert.deepEqual(f.reports, []);
    } finally { await f.harness.close(context); }
  }), { numRuns: 25 });
});
test('D1: invalid nodes and cycles are rejected before creation', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 64 }), length => { const nodes = Array.from({ length }, (_, i) => nodeOf('n' + i, 'A', false, i ? ['n' + (i - 1)] : [])); assert.equal(scheduleGraph(frozenOf(nodes)).length, length); nodes[0]!.dependencies.push(nodes.at(-1)!.id); assert.throws(() => orderedNodes(nodes), /dag_invalid/); }));
  assert.throws(() => orderedNodes([]), /node_limit/); assert.throws(() => orderedNodes(Array.from({ length: 65 }, (_, i) => nodeOf('n' + i))), /node_limit/);
});
for (const invalid of ['invalid_port', 'external_edit', 'stale_binding', 'unrelated']) test('D1: rejects ' + invalid + ' before dependent scheduling', async () => {
  const f = await fixture(); f.state.invalid = invalid;
  try { const id = await f.runtime.start(frozenOf([nodeOf('a'), nodeOf('b', 'A', true, ['a'])]), invalid); await f.harness.waitForTask(id as never, context); assert.equal(f.state.admitted.length, invalid === 'unrelated' ? 1 : 0); assert.equal((await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs['run-1']!.state, 'failed'); }
  finally { await f.harness.close(context); }
});
test('D1: extension selection and request identity are enforced', async () => {
  const f = await fixture();
  try { const frozen = frozenOf([nodeOf('a')]), id = await f.runtime.start(frozen, 'request'); assert.equal(await f.runtime.start(frozen, 'request'), id); await assert.rejects(f.runtime.start({ ...frozen, inputs: { changed: true } }, 'request'), /request_conflict/); await f.harness.waitForTask(id as never, context); assert.equal((await f.storage.scanTasks({ kind: 'aimo.workflow_supervisor' }, 100, undefined, context)).items.length, 1); }
  finally { await f.harness.close(context); }
  const disabled = await fixture({ selected: false }); try { await assert.rejects(disabled.runtime.start(frozenOf([nodeOf('a')]), 'request'), /not_selected/); } finally { await disabled.harness.close(context); }
});

test('D1: a profile revocation between validation and task creation is fenced in the creation commit', async () => {
  const f = await fixture();
  try {
    const selected = f.runtime.assertSelected.bind(f.runtime);
    f.runtime.assertSelected = async id => { await selected(id); await f.conversation.configure({ extensions: (await f.conversation.agent(context)).extensions.filter(extension => extension.name === 'aimo-core') }, context); };
    await assert.rejects(f.runtime.start(frozenOf([nodeOf('a')]), 'profile-race'), /extension_not_selected/);
    assert.equal((await f.storage.scanTasks({ kind: 'aimo.workflow_supervisor' }, 100, undefined, context)).items.length, 0);
    assert.equal(f.state.admitted.length, 0);
  } finally { await f.harness.close(context); }
});

test('D1: a deterministic operation cannot use parent authority to write another target', async () => {
  const f = await fixture(), prepare = f.host.admission.prepare;
  f.host.admission.prepare = async (...args) => {
    const result = await prepare(...args);
    return result.ok ? { ok: true, value: { ...result.value, normalizedCommand: { affectedTargets: [{ targetRef: 'B', write: true }] } } } : result;
  };
  try {
    const id = await f.runtime.start(frozenOf([nodeOf('a', 'A', true)]), 'cross-target');
    await f.harness.waitForTask(id as never, context);
    assert.equal(f.state.admitted.length, 0);
    assert.equal((await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs['run-1']!.nodes.a!.error, 'workflow_contract_effects');
  } finally { await f.harness.close(context); }
});

test('same-target writers stay ordered without predecessor receipt generations or caller generation hints', async () => {
  const f = await fixture(), prepare = f.services.prepare, admit = f.host.admission.admit;
  f.services.prepare = async (...args) => {
    const value = await prepare(...args);
    // Old executors can still supply a stale hint; workflow command identity must omit it.
    value.input.call.expectedGeneration = 999;
    value.input.call.afterReceipt = 'obsolete-receipt';
    return value;
  };
  f.host.admission.admit = async (...args) => {
    const result = await admit(...args);
    if (result.ok) delete f.state.executions.get(args[1].identityKey)!.receipt!.generation;
    return result;
  };
  try {
    const id = await f.runtime.start(frozenOf([nodeOf('first', 'A', true), nodeOf('second', 'A', true)]), 'no-generation');
    await f.harness.waitForTask(id as never, context);
    const run = (await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs['run-1']!;
    assert.equal(run.state, 'completed');
    assert.deepEqual(f.state.finished, ['first', 'second']);
    assert.ok(run.nodes.second!.dependencies.includes('first'));
    assert.equal(f.state.executions.size, 2);
    assert.deepEqual(f.reports, []);
  } finally { await f.harness.close(context); }
});
