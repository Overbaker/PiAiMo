// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Artifact } from '@aimo/contracts';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { success } from '../src/host/conversation-gate.js';
import { bindManagedOutput } from '../src/host/managed-output.js';
import type { ExecutionRecord } from '../src/records.js';
import { context, actor, fixture, resolved } from './host-l0-fixture.js';
import { value } from './snapshot-fixture.js';
import { fakeHost, openCore, ctx } from '../../../packages/ext-aimo-core/test/helpers.js';
import { IdentityDoc } from '../../../packages/ext-aimo-core/src/index.js';
import { fauxAssistantMessage, fauxToolCall, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';

for (const name of ['export_snapshot', 'save_document_as']) {
  test(`a faux parent receives the uploaded ${name} artifact when managedOutput and Path are omitted`, async () => {
    const f = await fixture();
    const target = structuredClone(resolved);
    target.catalog.operations = [{ ...target.catalog.operations[0]!, name, version: '1.0.0',
      mutability: name === 'export_snapshot' ? 'read_only' : 'mutating',
      parameterSchema: { type: 'object', required: ['Path'], properties: { Path: { type: 'string' } }, additionalProperties: false } }];
    const scope = { revision: 0, entries: [{ targetRef: 'target', role: 'editable' as const }] };
    f.store.put('run', 'run', { projectId: context.projectId, principalId: context.principalId, run: { runId: 'run', conversationId: context.conversationId } });
    const admission = new HostAdmissionService(f.authority, f.gate, f.ledger, f.reconciler, {
      target: async () => success(target), scope: async () => success(scope), scopeCurrent: () => success(scope),
      discovery: () => ({ capabilities: target.catalog, targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
        targets: [{ target: target.target, availability: 'Ready' }] } }),
      commitIntent: (context, intent) => f.bridge.commitIntent(context, intent), receipt: async () => undefined,
      code: async () => { throw new Error('No code'); },
      createExecution: (context, intent, target) => createLedgerExecution(f.store, {} as never, 'run', context, intent, target),
    });
    const executions = new HostExecutionService(f.store, f.ledger, f.authority, {
      getExecutionResult(_actor, id) { const record = f.store.require<ExecutionRecord>('execution', id); return record.result!; },
    }, {} as never, () => actor);
    const host = fakeHost();
    Object.assign(host, { admission, executions });
    const core = await openCore(host, () => new NodeExecutionEnv({ cwd: f.store.directory }));
    try {
      await core.harness.commit(async tx => Object.assign(await tx.doc(IdentityDoc, core.root.id), context), ctx);
      core.faux.setResponses([
        fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef: 'target', call: { kind: 'operation', name, version: '1.0.0', expectedGeneration: 1 } }), { stopReason: 'toolUse' }),
        transcript => {
          const message = transcript.messages.at(-1)!;
          assert.ok(message.role === 'toolResult' && !message.isError && message.content[0]?.type === 'text', JSON.stringify(message));
          const id = JSON.parse(message.content[0].text).executionId;
          const record = f.store.require<ExecutionRecord>('execution', id);
          assert.deepEqual(record.submit.managedOutput, { name: 'result.3dm' });
          assert.ok(record.submit.operationOrCode.kind === 'operation');
          assert.equal(record.submit.operationOrCode.parameters.Path, 'aimo-managed-output');
          const ref = { artifactId: 'document-output', version: 1 };
          const artifact = { ...ref, projectId: context.projectId, name: 'result.3dm', availability: 'available', sourceExecutionId: id, sourceRunId: 'run' } as Artifact;
          f.store.put('artifact', 'document-output:1', artifact);
          record.snapshot = { ...record.snapshot, dispatchState: 'terminal', outcome: 'succeeded', revision: 1, resultCompleteness: 'complete', artifactRefs: [ref] };
          record.result = { snapshot: record.snapshot, report: null, sourceEvidence: 'router_response' };
          f.store.put('execution', id, record);
          return fauxAssistantMessage(fauxToolCall('aimo_execution', { action: 'wait', executionIds: [id] }), { stopReason: 'toolUse' });
        },
        transcript => {
          const message = transcript.messages.at(-1)!;
          assert.ok(message.role === 'toolResult' && !message.isError && message.content[0]?.type === 'text');
          const receipt = Object.values(JSON.parse(message.content[0].text).receipts)[0] as { artifacts: unknown[] };
          assert.deepEqual(receipt.artifacts, [{ artifactId: 'document-output', version: 1, readPath: '/aimo/artifacts/document-output/1/result.3dm' }]);
          return fauxAssistantMessage('The document file is available in AiMo.');
        },
      ]);
      const settled = await (await core.root.submit({ type: 'input', content: 'Produce the document file for AiMo.' }, ctx)).wait(ctx);
      assert.equal(settled.status, 'done', JSON.stringify(settled));
      assert.equal(core.faux.state.callCount, 3);
    } finally { await core.close(); await f.close(); }
  });
}

test('managed defaults cover only standalone file-producing operations and preserve explicit local paths and names', () => {
  for (const name of ['export_snapshot', 'save_document_as', 'gh_export_snapshot', 'gh_save_document_as']) {
    const gh = name.startsWith('gh_');
    const target = gh ? { ...resolved.target, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const } : resolved.target;
    const input = { targetRef: 'target', call: { kind: 'operation' as const, name, version: '1.0.0', parameters: {} as Record<string, unknown> } };
    value(bindManagedOutput(input, target));
    assert.deepEqual((input.call as { managedOutput?: { name: string } }).managedOutput, { name: gh ? 'result.gh' : 'result.3dm' });
    const local = { targetRef: 'target', call: { kind: 'operation' as const, name, version: '1.0.0', parameters: { Path: 'D:\\local\\explicit.3dm' } } };
    value(bindManagedOutput(local, target));
    assert.equal('managedOutput' in local.call, false);
    assert.equal(local.call.parameters.Path, 'D:\\local\\explicit.3dm');
    const custom = { targetRef: 'target', call: { kind: 'operation' as const, name, version: '1.0.0', managedOutput: { name: gh ? 'custom.gh' : 'custom.3dm' } } };
    value(bindManagedOutput(custom, target));
    assert.equal(custom.call.managedOutput.name, gh ? 'custom.gh' : 'custom.3dm');
  }
  const save = { targetRef: 'target', call: { kind: 'operation' as const, name: 'save_document', version: '1.1.0' } };
  value(bindManagedOutput(save, resolved.target));
  assert.equal('managedOutput' in save.call, false);
});
