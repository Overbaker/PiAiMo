// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { DeviceEnvelope, ExecutionSubmit, ExecutionResult } from '@aimo/contracts';
import { AIMO_GH_COMPONENT_TYPE_ID } from '../../connector/src/gh-component-discovery.js';
import { RouterAdapter } from '../../connector/src/router.js';
import { reportSummary } from '../../connector/src/reports.js';
import { FakeArtifacts } from '../../connector/test/helpers.js';
import { GhInventoryRouter } from '../../connector/test/support/gh-inventory.js';
import { CloudHttp } from '../src/http.js';
import { AiMoSessionService } from '../src/sessions.js';
import { executionToolSelection } from '../src/execution-tools.js';
import { CloudError, id, now } from '../src/store.js';
import type { RunRecord, TargetReference } from '../src/records.js';
import { actor, account, eventually, executionResult, ManagedPiFactory, newTask } from './support/round2.js';

/** Real Cloud, authenticated WS, Connector discovery/preparation, and report projection.
 * Only the model and Windows Router host operations are fixture implementations. */
for (const generation of [undefined, 1, 7]) test(`GH target switching, execution and deleted-target rejection (document generation ${generation ?? 'legacy'})`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-gh-journey-'));
  const router = new class extends GhInventoryRouter {
    override async listInstances() {
      const instances = await super.listInstances();
      return instances.map(instance => ({ ...instance, Documents: instance.Documents.map(document => ({
        ...document, ...(generation === undefined ? {} : { TargetGeneration: instance.Kind === 'Rhino' ? generation + 10 : generation }),
      })) }));
    }
  }();
  const originalDocuments = [...router.documents];
  const submissions: ExecutionSubmit[] = []; const errors: unknown[] = []; let workError: unknown;
  let task: ReturnType<typeof newTask>;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try {
      assert.ok(callbacks.todo, 'task-progress callback must coexist with target references');
      await callbacks.todo('plan-first', { action: 'create', subject: 'Apply document A', delivery: 'host' });
      await callbacks.todo('plan-second', { action: 'create', subject: 'Execute document B', delivery: 'host', blockedBy: [1] });
      await callbacks.todo('start-first', { action: 'update', id: 1, status: 'in_progress' });
      const discover = async (reference?: string) => await callbacks.discover(reference) as { targetReferences: TargetReference[] };
      const initial = await discover();
      const document = (doc: string) => initial.targetReferences.find(value => value.target.kind === 'host_selector' && value.target.scope === 'GhDocument' && value.target.documentId === doc)!;
      const first = document(router.documents[0]!); const second = document(router.documents[1]!); assert.ok(first && second);
      assert.equal(first.target.kind === 'host_selector' && first.target.targetGeneration, generation);
      if (generation !== undefined && first.target.kind === 'host_selector') {
        assert.throws(() => service.createConversation(actor, task.project.projectId, {
          title: 'Reject a mismatched document generation',
          selectedTarget: { ...first.target, targetGeneration: generation + 1 },
        }), error => error instanceof CloudError && error.error.code === 'target_not_observed');
      }
      if (first.target.kind === 'host_selector') {
        assert.throws(() => service.createConversation(actor, task.project.projectId, {
          title: 'Reject a missing associated Rhino document',
          selectedTarget: { ...first.target, rhinoDocumentId: id() },
        }), error => error instanceof CloudError && error.error.code === 'target_not_observed');
      }
      const one = await discover(first.targetRef);
      const components = one.targetReferences.filter(value => value.target.kind === 'host_selector' && value.target.scope === 'GhComponent');
      assert.equal(components.length, 2);
      const spec = { displayLabel: 'Controller', summary: 'Fixture', body: ['Print("fixture");'] };
      const scaffold = await callbacks.execute('scaffold-code-only', { kind: 'compose', action: 'ComponentScaffold', spec }, [], undefined, first.targetRef) as ExecutionResult;
      assert.equal(scaffold.report!.target, null);
      assert.equal(router.components.get(router.documents[0]!)!.length, 2);
      await callbacks.execute('create-real-component', { kind: 'operation', name: 'gh_add_component', version: '1.0.0', parameters: { ComponentGuid: AIMO_GH_COMPONENT_TYPE_ID, Name: '', PivotX: 200, PivotY: 100, NickName: 'New controller' } }, [], undefined, first.targetRef);
      const afterCreation = await discover(first.targetRef);
      const created = afterCreation.targetReferences.find(value => value.target.kind === 'host_selector' && value.target.scope === 'GhComponent' && value.target.componentId === router.components.get(router.documents[0]!)!.at(-1)!.InstanceId)!;
      assert.ok(created); assert.equal(router.components.get(router.documents[0]!)!.length, 3);
      await discover(created.targetRef);
      const surface = await callbacks.toolSurface!();
      assert.equal(executionToolSelection(surface, [], { composeAction: 'ComponentApply' }).reason, 'ready');
      callbacks.activity!('apply-first-component', 'aimo_execute');
      await callbacks.execute('apply-first-component', { kind: 'compose', action: 'ComponentApply', spec }, [], undefined, created.targetRef);
      await callbacks.todo('finish-first', { action: 'update', id: 1, status: 'completed' });
      await callbacks.todo('start-second', { action: 'update', id: 2, status: 'in_progress' });
      const two = await discover(second.targetRef);
      const other = two.targetReferences.find(value => value.target.kind === 'host_selector' && value.target.scope === 'GhComponent' && value.target.documentId === router.documents[1])!;
      assert.ok(other); assert.notEqual(other.targetRef, components[0]!.targetRef);
      await discover(other.targetRef);
      const codeArtifactRef = await callbacks.createCode('controller.cs', 'Print("fixture");');
      callbacks.activity!('code-second-document', 'aimo_execute');
      await callbacks.execute('code-second-document', { kind: 'code', lane: 'GhCode', codeArtifactRef }, [], undefined, other.targetRef);
      await callbacks.todo('finish-second', { action: 'update', id: 2, status: 'completed' });
      await discover(components[0]!.targetRef); // Refresh the retained reference directly after another document's inventory.
      await callbacks.toolSurface!(); // Consume the same one-use cache as the Pi wrapper.
      router.components.set(router.documents[0]!, []);
      assert.equal((await callbacks.toolSurface!()).discovery, undefined, 'deleted selector must not retain an executable tool surface');
      await assert.rejects(callbacks.execute('deleted-component', { kind: 'code', lane: 'GhCode', codeArtifactRef }, [], undefined, components[0]!.targetRef), error => error instanceof CloudError && error.error.code === 'target_not_observed');
      router.documents.splice(0, 1);
      await discover();
      await assert.rejects(discover(components[0]!.targetRef), error => error instanceof CloudError && error.error.code === 'target_not_observed');
      await callbacks.complete('Both original component executions verified.', []);
    } catch (error) { workError = error; throw error; }
  });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account], piFactory: factory, taskProgress: true }); const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); let socket: WebSocket | undefined;
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    task = newTask(service); const pair = service.devices.pairing(actor.principalId, 'GH journey');
    const credentials = service.devices.pair({ pairingId: pair.pairingId, pairingCode: pair.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'gh-journey' });
    const adapter = new RouterAdapter(credentials.deviceId, router, new FakeArtifacts()); let epoch = '';
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsRhinoTargetBinding: true }, unsettledExecutions: [] })));
    socket.on('error', error => errors.push(error));
    socket.on('message', async bytes => {
      try {
        const message = JSON.parse(bytes.toString());
        if (message.kind === 'welcome') { epoch = message.connectionEpoch; return; }
        if (message.kind === 'discovery.request') send('discovery.result', await adapter.discover(message.payload), message.commandId);
        if (message.kind === 'execution.submit') {
          const submit: ExecutionSubmit = message.payload; const prepared = await adapter.prepare(submit, id());
          submissions.push(submit); const dispatched = await adapter.dispatch(prepared);
          const result = executionResult(submit.executionId); result.report = reportSummary(submit, dispatched.value, prepared.verb !== 'Execute');
          send('execution.result', result, message.commandId);
        }
        if (message.kind === 'error') errors.push(message.payload);
      } catch (error) { errors.push(error); }
    });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'Initial device discovery'); assert.deepEqual(errors, []);
    service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: service.devices.observed(credentials.deviceId).targets.targets.filter(e => e.target.kind === 'host_selector' && ['GhDocument', 'RhinoDocument'].includes(e.target.scope)).map((entry, index) => ({ entryId: 'document.' + index, target: entry.target, label: entry.displayName, role: entry.target.kind === 'host_selector' && entry.target.targetKind === 'Rhino' ? 'output' : 'edit', provenance: 'user' })) });
    const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0, 'GH journey finished');
    assert.deepEqual(errors, []); assert.ifError(workError);
    assert.equal(submissions.length, 4); assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
    const plan = service.progress.messages(task.conversation.conversationId)[0]!.taskPlan!;
    assert.deepEqual(plan.steps.map(step => step.status), ['completed', 'completed']);
    assert.equal(submissions[2]!.target.kind === 'host_selector' && submissions[2]!.target.scope === 'GhComponent' && submissions[2]!.target.documentId, originalDocuments[0]);
    assert.equal(submissions[3]!.target.kind === 'host_selector' && submissions[3]!.target.scope === 'GhComponent' && submissions[3]!.target.documentId, originalDocuments[1]);
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
});
