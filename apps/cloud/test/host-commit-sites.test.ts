// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HostArtifactService } from '../src/host/artifact-service.js';
import { HostDeliveryService, type DeliverySource } from '../src/host/delivery-service.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import { SessionQuestionService, createQuestionConversationPort } from '../src/host/question-service.js';
import { conversationKey, success } from '../src/host/conversation-gate.js';
import { context, actor, deferred, interactionFixture, value } from './host-interaction-fixture.js';
import { fixture as snapshotFixture, context as snapshotContext } from './snapshot-fixture.js';

function pauseMethod(object: object, key: string, occurrence = 1) {
  const methods = object as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = methods[key]!;
  const entered = deferred(), release = deferred();
  let calls = 0;
  methods[key] = async (...args) => {
    const result = await original.apply(object, args);
    if (++calls === occurrence) { entered.resolve(); await release.promise; }
    return result;
  };
  return { entered: entered.promise, resume: () => release.resolve() };
}
async function refusesAfterPause(pause: ReturnType<typeof pauseMethod>, pending: Promise<unknown>, revoke: () => void,
  state: () => unknown) {
  const settled = pending.then(value => ({ value }), error => ({ error }));
  await Promise.race([pause.entered, settled.then(() => { throw new Error('The operation did not reach its audited await boundary.'); })]);
  revoke();
  const before = structuredClone(state());
  pause.resume();
  const result = await settled;
  assert.ok('error' in result || !(result.value as { ok: boolean }).ok);
  assert.deepEqual(structuredClone(state()), before);
}

for (const boundary of ['authorize', 'scope', 'discover', 'receipt', 'unresolved', 'visible'] as const) {
  test(`snapshot.${boundary}: revoke while the real dependency is paused; no later store write`, async () => {
    const f = snapshotFixture();
    try {
      value(await f.service.build(snapshotContext));
      const target = value(await f.service.observedTargets(snapshotContext));
      // Build needs an absent pointer so the paused discovery is actually reached.
      if (['authorize', 'scope', 'discover'].includes(boundary)) {
        f.store.db.prepare("DELETE FROM records WHERE bucket IN ('aimo.snapshot','host_snapshot_blob')").run();
      }
      const receipt = { receiptId: 'receipt', outcome: 'succeeded' as const, artifacts: [], report: {} };
      f.receipts.set('execution', receipt);
      if (boundary === 'visible') f.unresolved.push({ executionId: 'execution', targetRef: target[0]!.targetRef, conversationId: snapshotContext.conversationId });
      const pause = pauseMethod(f.dependencies, boundary);
      const pending = boundary === 'receipt' ? f.service.mergeCreatedTargets(snapshotContext, 'execution', receipt)
        : ['unresolved', 'visible'].includes(boundary) ? f.service.updateUnresolved(snapshotContext) : f.service.build(snapshotContext);
      await refusesAfterPause(pause, pending, f.revoke, () => f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
    } finally { f.close(); }
  });
}

for (const boundary of ['observed', 'resolve'] as const) test(`scope.${boundary}: expansion cannot persist after revocation`, async () => {
  const f = interactionFixture();
  try {
    f.observed.add(f.refs[0]!);
    const pause = pauseMethod(f.scope, boundary);
    const pending = f.scope.propose(context, { expectedRevision: 0, changes: [{ op: 'add', targetRef: f.refs[0]!, role: 'reference' }] });
    await refusesAfterPause(pause, pending, f.revoke, () => f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
  } finally { f.close(); }
});

for (const boundary of ['authorize', 'receive'] as const) test(`artifacts.${boundary}: the read marker or completion cannot persist after revocation`, async () => {
  const f = interactionFixture();
  try {
    const path = join(f.directory, 'image.png'); writeFileSync(path, 'fixture');
    const artifacts = { authorize: () => ({ projectId: context.projectId, name: 'image.png', availability: 'available', mediaType: 'image/png', sourceExecutionId: 'execution' }),
      path: () => path, create: () => ({ uploadId: 'upload', uploadToken: 'token' }), receive: async () => {},
      complete: () => { f.store.put('completed', 'artifact', {}); return { artifactRef: { artifactId: 'artifact', version: 1 } }; } };
    const service = new HostArtifactService(artifacts as never, f.authority, () => actor, f.store, () => undefined);
    const pause = pauseMethod(boundary === 'authorize' ? service : artifacts, boundary);
    const pending = boundary === 'authorize' ? service.read(context, { path: '/aimo/artifacts/artifact/1/image.png', reader: 'parent', callId: 'call' })
      : service.store(context, { name: 'image.png', mimeType: 'image/png', bytes: Buffer.from('fixture') });
    await refusesAfterPause(pause, pending, f.revoke, () => f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
  } finally { f.close(); }
});

for (const [operation, boundary] of [['cancel', 'get'], ['reconcile', 'get'], ['subscribe', 'get'], ['markLinked', 'get'], ['acknowledgeReceipt', 'get'], ['acknowledgeReceipt', 'receiptCommitted']] as const) {
  test(`execution.${operation}.${boundary}: authorization is fresh at mutation`, async () => {
    const f = interactionFixture();
    try {
      const ledger = { markLinked() { f.store.put('linked', 'execution', {}); return {}; } };
      const service = new HostExecutionService(f.store, ledger as never, f.authority, {} as never, { control() { throw new Error('Stale dispatch'); }, reconcile() { f.store.put('query', 'execution', {}); } } as never, () => actor, Date.now, async () => true);
      service.get = async () => success({ executionId: 'execution', progress: {} } as never);
      f.store.put('execution', 'execution', { submit: {}, snapshot: { dispatchState: 'pending' } });
      f.store.put('notification_outbox', 'receipt:execution:1', { state: 'pending' });
      const pause = pauseMethod(service, boundary);
      const pending = operation === 'cancel' ? service.cancel(context, ['execution']) : operation === 'reconcile' ? service.reconcile(context, ['execution']) : operation === 'subscribe' ? service.subscribe(context, ['execution'], () => {}) : operation === 'markLinked' ? service.markLinked(context, 'execution') : service.acknowledgeReceipt(context, 'execution', 1);
      await refusesAfterPause(pause, pending, f.revoke, () => f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
    } finally { f.close(); }
  });
}

for (const boundary of ['prepareQuestionDecision', 'rebaseQuestion', 'deliver'] as const) test(`questions.${boundary}: the next record write cannot use stale access`, async () => {
  const f = interactionFixture();
  try {
    const scope = { binding: () => success(undefined), prepareQuestionDecision: async () => boundary === 'rebaseQuestion'
      ? { ok: false as const, error: { code: 'scope_stale' as const, message: 'Stale', currentRevision: 0 } } : success(() => undefined),
      rebaseQuestion: async () => success({ proposalId: 'proposal', expectedScopeRevision: 0 }) };
    const port = { opened: async () => {}, deliver: async () => {} };
    const service = new SessionQuestionService(f.store, f.authority, f.gate, port, scope);
    const record = { requestId: 'question', revision: 1, contextKey: conversationKey(context), principalId: context.principalId,
      questions: [{ id: 'scope', kind: 'scope', prompt: 'Expand?', options: ['accept', 'reject'] }],
      bindings: { scope: { proposalId: 'proposal', expectedScopeRevision: 0 } }, blocking: true, state: 'open', delivery: 'pending' };
    f.store.put('host_question', 'question', record);
    f.store.put('host_question_index', record.contextKey, { revision: 1, latest: { scope: 'question' } });
    const pause = pauseMethod(boundary === 'deliver' ? port : scope, boundary);
    const pending = service.answer(context, { requestId: 'question', expectedRevision: 1, answers: [{ id: 'scope', answer: 'accept' }] });
    await refusesAfterPause(pause, pending, f.revoke, () => f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
  } finally { f.close(); }
});

for (const [boundary, occurrence] of [['executions', 1], ['artifact', 1], ['artifact', 2]] as const) test(`delivery.${boundary}.${occurrence}: final callback refuses revoked access`, async () => {
  const f = interactionFixture();
  try {
    const ref = { artifactId: 'artifact', version: 1 }, sha256 = 'sha256:' + 'a'.repeat(64);
    const source: DeliverySource = { executions: async () => success([{ executionId: 'execution', complete: true, managedOutputs: [], receipt: { receiptId: 'receipt', outcome: 'succeeded', artifacts: [ref], report: {} } }]),
      artifact: async () => success({ artifactRef: ref, sourceExecutionId: 'execution', complete: true, sha256, size: 12 }), evidence: async () => undefined, savedPath: () => undefined };
    const service = new HostDeliveryService(f.authority, f.gate, source);
    const pause = pauseMethod(source, boundary, occurrence);
    let commits = 0;
    const pending = service.complete(context, { summary: 'Saved', deliverables: [{ kind: 'file', artifactRef: ref, evidence: { sha256, size: 12 } }] }, async () => { commits++; });
    await refusesAfterPause(pause, pending, f.revoke, () => commits);
  } finally { f.close(); }
});

test('questions.status: the Durable bridge is never invoked after revocation during status discovery', async () => {
  const f = interactionFixture();
  try {
    let writes = 0;
    const bridge = { status: async () => 'idle' as const, publish: async () => {}, resume: async () => { writes++; }, submit: async () => { writes++; }, write: async () => { writes++; } };
    const port = createQuestionConversationPort(bridge, context => ({ context, before: success({ context, scope: { revision: 0, entries: [] }, frozen: false, locked: false, epoch: 0 }), read: () => {
      const allowed = f.authority.authorize(context);
      return allowed.ok ? success({ context, scope: { revision: 0, entries: [] }, frozen: false, locked: false, epoch: 0 }) : allowed;
    } }));
    const pause = pauseMethod(bridge, 'status');
    const pending = port.deliver(context, { requestId: 'question', revision: 1, blocking: false, state: 'answered', contextKey: conversationKey(context), principalId: context.principalId, questions: [], bindings: {}, delivery: 'pending' }, false);
    await refusesAfterPause(pause, pending, f.revoke, () => writes);
  } finally { f.close(); }
});

for (const boundary of ['commitIntent', 'target', 'scope'] as const) test(`admission.${boundary}: revocation during the dependency prevents allocation`, async () => {
  const { fixture, context, operation } = await import('./host-l0-fixture.js');
  const f = await fixture();
  try {
    const intent = value(await f.admission.prepare(context, { taskId: 'task', callId: boundary }, operation));
    const dependencies = (f.admission as unknown as { dependencies: object }).dependencies;
    const pause = pauseMethod(dependencies, boundary);
    const pending = f.admission.admit(context, intent);
    await refusesAfterPause(pause, pending, () => { f.authority.authorize = () => ({ ok: false, error: { code: 'unauthorized', message: 'Revoked' } }); },
      () => f.store.all('execution'));
    assert.equal(f.creates, 0);
  } finally { await f.close(); }
});

test('delivery.evidence: revoked authorization prevents completion after structural evidence', async () => {
  const f = interactionFixture();
  try {
    const ref = { artifactId: 'artifact', version: 1 }, sha256 = 'sha256:' + 'a'.repeat(64);
    const evidence = { objectCount: 6, wireCount: 8, sha256 };
    const source: DeliverySource = { executions: async () => success([{ executionId: 'execution', complete: true, managedOutputs: [{ artifactRef: ref, complete: true }], receipt: { receiptId: 'receipt', outcome: 'succeeded', artifacts: [ref], report: {} } }]),
      artifact: async () => success({ artifactRef: ref, sourceExecutionId: 'execution', complete: true, sha256, size: 12 }), evidence: async () => evidence, savedPath: () => undefined };
    const service = new HostDeliveryService(f.authority, f.gate, source);
    const pause = pauseMethod(source, 'evidence');
    let commits = 0;
    const pending = service.complete(context, { summary: 'Saved', deliverables: [{ kind: 'gh_definition', artifactRef: ref, evidence }] } as never, async () => { commits++; });
    await refusesAfterPause(pause, pending, f.revoke, () => commits);
  } finally { f.close(); }
});

for (const mode of ['status', 'subscribe'] as const) test(`progress.${mode}.read: revocation prevents persisted progress and callbacks`, async () => {
  const { projectionFixture, timestamp } = await import('../../../packages/durable-host/test/durable-projector-fixture.js');
  const { HostProgressService } = await import('../src/host/progress-service.js');
  const { captureCommitFence } = await import('../src/host/commit-after-await.js');
  const f = interactionFixture(), projection = projectionFixture();
  const source = { running: async () => [], read: async () => success({ executionId: 'execution', context, admittedAt: timestamp,
    progress: { stage: 'admitted' as const, elapsedMs: 0, lastObservedAt: new Date(timestamp).toISOString(), uiThread: 'unknown' as const } }) };
  const service = new HostProgressService(projection.eventStore, source, { fence: context => captureCommitFence(context, f.authority) });
  try {
    const pause = pauseMethod(source, 'read');
    const pending = mode === 'status' ? service.status(context, ['execution']) : service.subscribe(context, ['execution'], () => { throw new Error('Stale callback'); });
    await refusesAfterPause(pause, pending, f.revoke, () => projection.store.cursor(context.conversationId));
    assert.equal(projection.store.cursor(context.conversationId), 0);
  } finally { await service.stop(); await projection.close(); f.close(); }
});

for (const boundary of ['snapshotPages', 'promptPages'] as const) test(`environment.${boundary}: withdrawal prevents filesystem and container allocation`, async () => {
  const { cloudConversationEnvironment } = await import('../src/durable/environment.js');
  const { readdirSync } = await import('node:fs');
  const f = interactionFixture();
  try {
    let opened = 0;
    const dependencies = { snapshotPages: async () => success([]), promptPages: async () => ({ snapshotId: 'snapshot', formalSpecs: false, pages: [] }) };
    const pause = pauseMethod(dependencies, boundary);
    const factory = cloudConversationEnvironment({ bundle: { contents: {}, manifest: { contentHash: 'sha256:' + 'a'.repeat(64) } } } as never,
      f.directory, f.authority, { pages: () => dependencies.snapshotPages() } as never, { open: async () => { opened++; return {}; } } as never,
      () => dependencies.promptPages());
    const pending = factory(context);
    await refusesAfterPause(pause, pending, f.revoke, () => ({ files: readdirSync(f.directory), opened }));
    assert.equal(opened, 0);
  } finally { f.close(); }
});
