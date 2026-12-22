// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import { ExecutionReceiptSchema, validateHostInput } from '@aimo/host-api';
import { HostArtifactService } from '../src/host/artifact-service.js';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import { HostDeliveryService, createSessionDeliverySource } from '../src/host/delivery-service.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { executionReceipt } from '../src/host/execution-receipt.js';
import { success } from '../src/host/conversation-gate.js';
import type { ExecutionRecord } from '../src/records.js';
import { resolved } from './host-l0-fixture.js';
import { actor, context, interactionFixture, value } from './host-interaction-fixture.js';
import { fakeHost, openCore, ctx } from '../../../packages/ext-aimo-core/test/helpers.js';
import { IdentityDoc, aimoDocuments } from '../../../packages/ext-aimo-core/src/index.js';
import { fauxAssistantMessage, fauxToolCall, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';

function captureFixture() {
  const f = interactionFixture();
  const ref: ArtifactRef = { artifactId: 'capture', version: 1 };
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ZkAAAAASUVORK5CYII=', 'base64');
  const path = join(f.directory, 'capture.png');
  let metadata: Artifact;
  let granted = true;
  let byteReads = 0;
  const artifacts = {
    authorize(_actor: unknown, incoming: ArtifactRef) {
      if (!granted || !metadata || incoming.artifactId !== ref.artifactId || incoming.version !== ref.version) throw new Error('Artifact access refused');
      return metadata;
    },
    path() { byteReads++; return path; },
  };
  const service = new HostArtifactService(artifacts as never, f.authority, () => actor, f.store, () => 'run');
  const ledger = new ExecutionIdentityLedger(f.store, 'capture-pair');
  ledger.reconcile(ledger.pair(), []);
  const links = new ExecutionLinkReconciler(ledger, { ensureLinkAndTracker: async () => {} } as never, error => { throw error; });
  const target = structuredClone(resolved);
  target.catalog.operations = [{ ...target.catalog.operations[0]!, name: 'capture_viewport', version: '1.0.0', mutability: 'read_only' }];
  const scope = { revision: 0, entries: [{ targetRef: 'target', role: 'reference' as const }] };
  f.store.put('run', 'run', { principalId: context.principalId, projectId: context.projectId, run: { runId: 'run', conversationId: context.conversationId } });
  const admission = new HostAdmissionService(f.authority, f.gate, ledger, links, {
    target: async () => success(target), scope: async () => success(scope), scopeCurrent: () => success(scope),
    commitIntent: async () => {}, receipt: async () => undefined, code: async () => { throw new Error('No code'); },
    createExecution: (context, intent, target) => createLedgerExecution(f.store, {} as never, 'run', context, intent, target),
  });
  const sessions = { getExecutionResult: (_actor: unknown, executionId: string) => {
    const record = f.store.require<ExecutionRecord>('execution', executionId);
    return record.result ?? { snapshot: record.snapshot, report: null, sourceEvidence: 'unresolved' as const };
  } };
  const executions = new HostExecutionService(f.store, ledger, f.authority, sessions as never,
    { reconcile: async () => {} } as never, () => actor);
  const delivery = new HostDeliveryService(f.authority, f.gate, createSessionDeliverySource({
    store: f.store, authority: f.authority, sessions: sessions as never, artifacts: artifacts as never,
    artifactService: service, actor: () => actor,
  }));
  function settle(executionId: string) {
    const record = f.store.require<ExecutionRecord>('execution', executionId);
    assert.equal(record.submit.operationOrCode.kind, 'operation');
    assert.equal((record.submit.operationOrCode as { name: string }).name, 'capture_viewport');
    assert.equal(record.submit.managedOutput, undefined);
    writeFileSync(path, image);
    metadata = { ...ref, projectId: context.projectId, name: 'Rhino Perspective capture.png', mediaType: 'image/png',
      sourceExecutionId: executionId, sourceRunId: 'run', availability: 'available', size: image.length,
      contentHash: 'sha256:' + 'a'.repeat(64), kind: 'image' } as Artifact;
    f.store.put('artifact', 'capture:1', metadata);
    record.snapshot = { ...record.snapshot, revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [ref] };
    record.result = { snapshot: record.snapshot, report: null, sourceEvidence: 'router_response' };
    f.store.put('execution', executionId, record);
    return record;
  }
  return { ...f, ref, image, service, admission, executions, delivery, settle, artifacts, links,
    get byteReads() { return byteReads; }, revokeArtifact() { granted = false; } };
}

test('capture execution receipt leads the faux parent through image read and accepted aimo_complete', async () => {
  const f = captureFixture();
  const host = fakeHost();
  Object.assign(host, { admission: f.admission, executions: f.executions, artifacts: f.service, delivery: f.delivery });
  const core = await openCore(host, () => new NodeExecutionEnv({ cwd: f.directory }));
  let executionId = '', readPath = '';
  try {
    await core.harness.commit(async tx => {
      Object.assign(await tx.doc(IdentityDoc, core.root.id), context);
      (await tx.doc(aimoDocuments['aimo.status'], core.root.id)).state = 'answering';
    }, ctx);
    core.faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef: 'target', call: { kind: 'operation', name: 'capture_viewport', version: '1.0.0' } }), { stopReason: 'toolUse' }),
      transcript => {
        const result = transcript.messages.at(-1)!;
        assert.equal(result.role, 'toolResult');
        if (result.role !== 'toolResult' || result.content[0]?.type !== 'text') throw new Error('No admission');
        executionId = JSON.parse(result.content[0].text).executionId;
        f.settle(executionId);
        return fauxAssistantMessage(fauxToolCall('aimo_execution', { action: 'wait', executionIds: [executionId] }), { stopReason: 'toolUse' });
      },
      transcript => {
        const result = transcript.messages.at(-1)!;
        if (result.role !== 'toolResult' || result.content[0]?.type !== 'text') throw new Error('No receipt');
        const receipt = JSON.parse(result.content[0].text).receipts[executionId];
        validateHostInput(ExecutionReceiptSchema, receipt);
        readPath = receipt.artifacts[0].readPath;
        assert.equal(readPath, '/aimo/artifacts/capture/1/Rhino Perspective capture.png');
        return fauxAssistantMessage(fauxToolCall('read', { path: readPath }), { stopReason: 'toolUse' });
      },
      transcript => {
        const result = transcript.messages.at(-1)!;
        assert.ok(result.role === 'toolResult' && result.content.some(block => block.type === 'image' && block.data === f.image.toString('base64')));
        return fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'Captured and reviewed the model', deliverables: [{ kind: 'view', artifactRef: f.ref }] }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('Delivered'),
    ]);
    const submission = await core.root.submit({ type: 'input', content: 'Capture and deliver' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const messages = (await core.root.context(ctx)).messages;
    const completion = messages.find(message => message.role === 'toolResult' && message.toolName === 'aimo_complete');
    assert.ok(completion?.role === 'toolResult' && !completion.isError, JSON.stringify(completion));
    assert.equal((await core.harness.snapshot(aimoDocuments['aimo.status'], core.root.id, ctx))?.state, 'delivered');
    assert.equal(core.faux.state.callCount, 5);
    const record = f.store.require<ExecutionRecord>('execution', executionId);
    const notificationReceipt = executionReceipt(executionId, resolved.incarnation, record.result!, undefined,
      ref => f.artifacts.authorize(actor, ref).name);
    assert.equal(notificationReceipt?.artifacts[0]?.readPath, readPath);
    assert.equal(value(await f.executions.reconcile(context, [executionId]))[executionId]?.artifacts[0]?.readPath, readPath);
  } finally { await core.close(); await f.links.close(); f.close(); }
});

test('artifact version aliases read images; wrong names suggest the exact path only after authorization', async () => {
  const f = captureFixture();
  try {
    const intent = value(await f.admission.prepare(context, { taskId: 'task', callId: 'capture' }, {
      targetRef: 'target', call: { kind: 'operation', name: 'capture_viewport', version: '1.0.0' },
    }));
    f.settle(value(await f.admission.admit(context, intent)).executionId);
    const visual = { summary: 'Capture', deliverables: [{ kind: 'image' as const, artifactRef: f.ref }] };
    const missing = await f.delivery.complete(context, visual, async () => { throw new Error('Unreviewed image must not deliver'); });
    assert.ok(!missing.ok && missing.error.code === 'visual_review_missing');
    value(await f.service.read(context, { path: '/aimo/artifacts/capture/1', reader: 'worker', callId: 'advisory-review' }));
    const advisoryRead = await f.delivery.complete(context, visual, async () => { throw new Error('Advisory reads must not deliver'); });
    assert.ok(!advisoryRead.ok && advisoryRead.error.code === 'visual_review_missing');
    for (const path of ['/aimo/artifacts/capture/1', '/aimo/artifacts/capture/1/']) {
      const read = value(await f.service.read(context, { path, reader: 'parent', callId: path }));
      assert.deepEqual(read.content, [{ type: 'image', mimeType: 'image/png', data: f.image.toString('base64') }]);
    }
    value(await f.delivery.complete(context, visual, async () => {}));
    const wrong = await f.service.read(context, { path: '/aimo/artifacts/capture/1/viewport.png', reader: 'parent', callId: 'wrong' });
    assert.ok(!wrong.ok && wrong.error.message.includes('/aimo/artifacts/capture/1/Rhino Perspective capture.png'));
    for (const path of ['/aimo/artifacts/capture/1/..', '/aimo/artifacts/capture/1/../capture.png', '/aimo/artifacts/capture/0', '/aimo/artifacts/capture/1/capture.png/']) {
      assert.equal((await f.service.read(context, { path, reader: 'parent', callId: 'invalid' })).ok, false);
    }
    const reads = f.byteReads;
    f.revokeArtifact();
    for (const suffix of ['', '/', '/wrong.png']) {
      const denied = await f.service.read(context, { path: '/aimo/artifacts/capture/1' + suffix, reader: 'parent', callId: 'revoked' });
      assert.ok(!denied.ok && denied.error.code === 'artifact_unauthorized');
      assert.ok(!denied.ok && !denied.error.message.includes('Rhino Perspective'));
    }
    assert.equal(f.byteReads, reads);
  } finally { await f.links.close(); f.close(); }
});
