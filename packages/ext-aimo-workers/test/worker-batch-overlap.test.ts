// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Harness, MemoryStorage, configure, createRegistry, defineExtension, type JsonObject, type TaskId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { workerServices } from '@aimo/durable-host';
import { createWorkerBatchTasks, defaultLimits, IdentityDoc, Reservations, StatusDoc, workerBatchContractContent,
  type WorkerBatchJobInput, type WorkerBatchPorts, type WorkerLimits } from '../src/index.js';

const hashContract = (content: string) => 'sha256:' + createHash('sha256').update(content).digest('hex');
const json = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value));
const identity = { tenant: 't', principalId: 'u', projectId: 'p', conversationId: 'parent' };
const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
const wait = async (predicate: () => boolean | Promise<boolean>) => {
  const until = Date.now() + 5000;
  while (!await predicate()) { if (Date.now() > until) assert.fail('bounded fixture did not settle'); await new Promise(resolve => setTimeout(resolve, 5)); }
};

async function fixture(options: { limits?: Partial<WorkerLimits>; dispatch?: boolean; hints?: boolean;
  onModel?: (id: string, signal?: AbortSignal) => Promise<void>; invalid?: string[]; unknown?: string[] } = {}) {
  const models = createModels(), faux = fauxProvider(), storage = new MemoryStorage(), registry = createRegistry();
  const entered: string[] = [], published: string[] = [], deliveries: JsonObject[][] = [], hints: { timeoutMs: number; taskIds: readonly number[] }[] = [];
  let running = 0, peak = 0, harness!: Harness;
  models.setProvider(faux.provider);
  const model = { role: 'workerFast' as const, provider: faux.provider.id, id: faux.getModel().id, configRevision: 'frozen', model: { provider: faux.provider.id, modelId: faux.getModel().id } };
  faux.setResponses(Array.from({ length: 64 }, () => async (transcript: any, request: any) => {
    const id = JSON.parse(transcript.messages[0].content).id as string;
    entered.push(id); running++; peak = Math.max(peak, running);
    try { await options.onModel?.(id, request.signal); return fauxAssistantMessage('draft'); }
    finally { running--; }
  }));
  const limits = { ...defaultLimits, concurrent: 2, perRun: 2, perPrincipal: 2, perProvider: 2, ...options.limits };
  const ports: WorkerBatchPorts = { hashContract, limits, journalCommit: work => harness.commit(work, context), active: async () => true,
    generate: async (input, signal) => {
      const answer = await models.completeSimple(faux.getModel(), { messages: [{ role: 'user', content: JSON.stringify({ id: input.id }), timestamp: Date.now() }] }, { signal, maxRetries: 0 });
      return { raw: json(answer), text: 'draft', usage: json(answer.usage), physicallySettled: !options.unknown?.includes(input.id) };
    },
    validate(input) { if (options.invalid?.includes(input.id)) throw new Error('invalid'); return { valid: true }; },
    async publish(input, _validated, receipt, signal) { signal.throwIfAborted(); published.push(input.id); return { batchId: input.id, modelReceipt: receipt }; },
    async complete(_input, outputs) { deliveries.push(outputs); },
  };
  const tasks = createWorkerBatchTasks(ports);
  registry.install(defineExtension({ name: 'overlap-test', tasks: [tasks.batch, tasks.job] }));
  harness = await Harness.open(storage, { models, registry, settings: { model: model.model } }, context);
  if (options.hints !== false) {
    const host = workerServices({ harness, models: {} as never, runKey: () => 'run', authorize: () => true });
    ports.waitForCapacity = async input => { hints.push(input); await host.waitForCapacity!(input); };
  }
  const parent = await harness.createConversation({ ownership: { kind: 'ownerless' }, init: async (tx, id) => {
    Object.assign(await tx.doc(IdentityDoc, id), identity); await tx.doc(StatusDoc, id); await configure(tx, id, { extensions: registry.snapshot().installed() });
  } }, context);
  const start = async (count = 3, requestId = 'request') => {
    const input: WorkerBatchJobInput = { identity, run: 'run', requestId, stopRevision: 0, deadline: Date.now() + 10000, model,
      ...(options.dispatch === false ? {} : { dispatch: 'bounded-overlap' as const }),
      batches: Array.from({ length: count }, (_, index) => {
        const spec = { id: 'batch-' + index, purpose: 'Independent unverified draft', stageIds: ['anchor-' + index], payload: { requirement: 'At least 3 rooms' } };
        return { ...spec, contractHash: hashContract(workerBatchContractContent(spec)) };
      }) };
    const taskId = await parent.commit(tx => tx.createTask(tasks.job, input, { ownership: { kind: 'conversation' } }), context);
    harness.resume(); return { taskId, input };
  };
  const reservations = async () => (await harness.snapshot(Reservations, context))!.entries;
  return { harness, storage, parent, entered, published, deliveries, hints, start, reservations, get peak() { return peak; },
    done: () => parent.waitForIdle(context), record: (id: TaskId) => harness.getTask(id, context), close: () => harness.close(context) };
}

test('two actual SDK requests overlap, later batches publish first, and final outputs retain input order', { timeout: 15000 }, async () => {
  const gates = [gate(), gate(), gate()];
  const f = await fixture({ onModel: id => gates[Number(id.slice(6))]!.promise });
  try {
    const { taskId } = await f.start();
    await wait(() => f.entered.length === 2);
    assert.equal(f.peak, 2); assert.equal(f.deliveries.length, 0);
    gates[1]!.release();
    await wait(() => f.published.includes('batch-1') && f.entered.includes('batch-2'));
    assert.deepEqual(f.published, ['batch-1']); assert.equal(f.deliveries.length, 0);
    gates[2]!.release(); await wait(() => f.published.includes('batch-2'));
    gates[0]!.release(); await f.done();
    assert.equal((await f.record(taskId))!.state.status, 'terminal');
    assert.deepEqual(f.deliveries[0]!.map(output => output.batchId), ['batch-0', 'batch-1', 'batch-2']);
    assert.equal(f.hints.some(hint => hint.timeoutMs > 100), true);
    assert(Object.values(await f.reservations()).every(entry => entry.state === 'released' && entry.physical === 'settled'));
  } finally { gates.forEach(item => item.release()); await f.close(); }
});

for (const axis of ['concurrent', 'perRun', 'perPrincipal', 'perProvider'] as const) test(`overlap preserves existing ${axis}=1 capacity`, { timeout: 15000 }, async () => {
  const first = gate(), second = gate(), f = await fixture({ limits: { [axis]: 1 }, onModel: id => id === 'batch-0' ? first.promise : second.promise });
  try {
    await f.start(2); await wait(() => f.entered.length === 1);
    assert.deepEqual(f.entered, ['batch-0']);
    first.release(); await wait(() => f.entered.length === 2); assert.equal(f.peak, 1);
    second.release(); await f.done(); assert.equal(f.deliveries.length, 1);
  } finally { first.release(); second.release(); await f.close(); }
});

test('missing dispatch retains serial v1 next/join behavior under capacity two', { timeout: 15000 }, async () => {
  const first = gate(), f = await fixture({ dispatch: false, onModel: id => id === 'batch-0' ? first.promise : Promise.resolve() });
  try {
    const { taskId } = await f.start(2); await wait(() => f.entered.length === 1);
    const record = await f.record(taskId);
    assert.equal('checkpoint' in record!.state && (record!.state.checkpoint as any).phase, 'join');
    first.release(); await f.done(); assert.equal(f.peak, 1); assert.equal(f.deliveries.length, 1);
  } finally { first.release(); await f.close(); }
});

for (const queue of ['global', 'run'] as const) test(`full ${queue} queue leaves stable pending index and wakes without refusing undispatched batches`, { timeout: 15000 }, async () => {
  const f = await fixture({ hints: false, limits: { queued: queue === 'global' ? 1 : 8, perRunQueued: 1 } });
  try {
    await f.harness.commit(async tx => {
      const entries = (await tx.doc(Reservations)).entries;
      for (const [index, state] of ['running', 'running', 'queued'].entries()) entries['external-' + index] = { taskId: 9000 + index, supervisorId: 9000, packageId: 'external-' + index,
        run: queue === 'run' ? 'run' : 'other-run', principal: 'other-user', provider: 'other-provider', state: state as 'running' | 'queued', physical: 'prepared', createdAt: Date.now() };
    }, context);
    const { taskId } = await f.start(3);
    await wait(async () => { const record = await f.record(taskId); return 'checkpoint' in record!.state && ((record!.state.checkpoint as any).wake ?? 0) >= 2; });
    const record = await f.record(taskId), checkpoint = 'checkpoint' in record!.state && record!.state.checkpoint as any;
    assert.equal(checkpoint.index, 0); assert.deepEqual(checkpoint.children, []); assert.equal(f.entered.length, 0);
    await f.harness.commit(async tx => { for (const entry of Object.values((await tx.doc(Reservations)).entries)) entry.state = 'released'; }, context);
    await f.done(); assert.equal(f.deliveries.length, 1); assert.equal(f.entered.length, 3); assert.equal(f.peak <= 2, true);
  } finally { await f.close(); }
});

test('two producers reserve against the same transactionally updated global capacity', { timeout: 15000 }, async () => {
  const blocked = gate(), f = await fixture({ onModel: () => blocked.promise });
  try {
    await Promise.all([f.start(3, 'request-a'), f.start(3, 'request-b')]);
    await wait(() => f.entered.length === 2);
    assert.equal(Object.values(await f.reservations()).filter(entry => entry.state === 'running').length, 2);
    blocked.release(); await f.done(); assert.equal(f.peak, 2); assert.equal(f.entered.length, 6); assert.equal(f.deliveries.length, 2);
  } finally { blocked.release(); await f.close(); }
});

test('first failure stops pending admission, retains a published sibling, and cancels remaining owned work', { timeout: 15000 }, async () => {
  const gates = [gate(), gate(), gate(), gate()], f = await fixture({ invalid: ['batch-0'], onModel: id => gates[Number(id.slice(6))]!.promise });
  try {
    const { taskId } = await f.start(4); await wait(() => f.entered.length === 2);
    gates[1]!.release(); await wait(() => f.published.includes('batch-1') && f.entered.includes('batch-2'));
    gates[0]!.release();
    await wait(async () => { const record = await f.record(taskId); return ['completing', 'terminal'].includes(record!.state.status); });
    assert.equal(f.entered.includes('batch-3'), false);
    gates[2]!.release(); await f.done();
    const record = await f.record(taskId); assert.equal(record!.state.status === 'terminal' && record!.state.outcome.status, 'failed');
    assert.deepEqual(f.published, ['batch-1']); assert.equal(f.deliveries.length, 0);
  } finally { gates.forEach(item => item.release()); await f.close(); }
});

test('unknown physical outcome keeps its quota, stops pending work, and never replays inference', { timeout: 15000 }, async () => {
  const gates = [gate(), gate()], f = await fixture({ unknown: ['batch-0'], onModel: id => gates[Number(id.slice(6))]!.promise });
  try {
    const { taskId } = await f.start(3); await wait(() => f.entered.length === 2);
    gates[0]!.release(); await wait(async () => ['completing', 'terminal'].includes((await f.record(taskId))!.state.status));
    gates[1]!.release(); await f.done();
    const reservation = Object.values(await f.reservations()).find(entry => entry.packageId === 'batch-0')!;
    assert.equal(reservation.physical, 'unknown'); assert.equal(reservation.state, 'running');
    assert.equal(f.entered.includes('batch-2'), false); f.harness.resume(); await f.done(); assert.equal(f.entered.length, 2);
  } finally { gates.forEach(item => item.release()); await f.close(); }
});

test('aborting an overlap owner cancels its scoped capacity wait and all children without pending admission', { timeout: 15000 }, async () => {
  const blocked = gate(), f = await fixture({ onModel: () => blocked.promise });
  try {
    const { taskId } = await f.start(3); await wait(() => f.entered.length === 2);
    const stopping = f.harness.abortTask(taskId, context);
    blocked.release(); await stopping; await f.done();
    assert.equal(f.entered.length, 2); assert.equal(f.deliveries.length, 0); assert.deepEqual(f.published, []);
    assert.equal((await f.record(taskId))!.state.status, 'terminal');
  } finally { blocked.release(); await f.close(); }
});

test('durable sleep without capacity hints preserves admitted children and the next input index', { timeout: 15000 }, async () => {
  const blocked = gate(), f = await fixture({ hints: false, onModel: () => blocked.promise });
  try {
    const { taskId } = await f.start(3);
    await wait(async () => f.entered.length === 2 && (await f.record(taskId))!.state.status === 'sleeping');
    const sleeping = await f.record(taskId);
    assert.equal('checkpoint' in sleeping!.state && (sleeping!.state.checkpoint as any).index, 2);
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(f.entered.length, 2);
    blocked.release(); await f.done();
    assert.deepEqual([...f.entered].sort(), ['batch-0', 'batch-1', 'batch-2']);
    assert.equal(f.deliveries.length, 1);
  } finally { blocked.release(); await f.close(); }
});

test('aborting a sleeping overlap owner cancels its children before admitting another batch', { timeout: 15000 }, async () => {
  const blocked = gate(), f = await fixture({ hints: false, onModel: () => blocked.promise });
  try {
    const { taskId } = await f.start(3);
    await wait(async () => f.entered.length === 2 && (await f.record(taskId))!.state.status === 'sleeping');
    const stopping = f.harness.abortTask(taskId, context);
    blocked.release(); await stopping; await f.done();
    assert.equal(f.entered.length, 2);
    assert.deepEqual(f.published, []); assert.equal(f.deliveries.length, 0);
    const record = await f.record(taskId);
    assert.equal(record!.state.status === 'terminal' && record!.state.outcome.status, 'aborted');
  } finally { blocked.release(); await f.close(); }
});
