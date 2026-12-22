// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import type { ExecutionResult, RunIntent } from '@aimo/contracts';
import type { RunRecord } from '../../apps/cloud/src/records.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { CloudError, id } from '../../apps/cloud/src/store.js';
import { CompletionBlockedError } from '../../apps/cloud/src/workflow-errors.js';
import { actor, account, eventually, ManagedPiFactory } from '../../apps/cloud/test/support/round2.js';
import { CloudArtifacts } from '../../apps/connector/src/artifacts.js';
import { Journal } from '../../apps/connector/src/journal.js';
import { ConnectorEngine } from '../../apps/connector/src/engine.js';
import { DeviceSession } from '../../apps/connector/src/channel.js';
import { RouterAdapter, type RouterPort } from '../../apps/connector/src/router.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');

for (const failureMode of ['transient failure', 'persistent failure', 'transport exception']) {
  const permanentFailure = failureMode === 'persistent failure';
  test('online original artifact recovery has one host dispatch: ' + failureMode, { timeout: 20_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aimo-online-recovery-'));
    let workError: unknown; let puts = 0; let dispatches = 0; let queries = 0; let discoveries = 0;
    let original: ExecutionResult | undefined;
    const pi = new ManagedPiFactory(async (_manager, cb, context, signal) => {
      try {
        const before = discoveries;
        await cb.discover(); await cb.toolSurface?.();
        // The gateway reuses a device catalog for 30 s per device/epoch/target (orchestration-efficiency, ca2bfc3), so an
        // earlier discovery of this run may already have supplied it; the pair never asks the Router twice.
        assert.ok(discoveries - before <= 1, 'explicit discovery is reused by the next tool surface');
        await assert.rejects(cb.reconcile!(id(), signal), (e: unknown) => e instanceof CloudError && e.error.code === 'execution_forbidden');
        original = await cb.execute('original-host-call', { kind: 'operation', name: 'test_preview', version: '1.0.0', parameters: {} }, [], signal) as ExecutionResult;
        assert.equal(original.snapshot.outcome, 'succeeded');
        if (permanentFailure) {
          assert.equal(original.snapshot.resultCompleteness, 'incomplete');
          assert.match(original.snapshot.error!.message, /HTTP 503/);
          assert.doesNotMatch(JSON.stringify(original), /temporary upstream failure/);
          await assert.rejects(cb.complete('Changing the summary cannot clear this.', []), (e: unknown) => e instanceof CompletionBlockedError && e.blockers[0]?.executionId === original!.snapshot.executionId && e.blockers[0].nextAction === 'aimo_reconcile');
          const retried = await cb.reconcile!(original.snapshot.executionId, signal);
          assert.equal(retried.snapshot.resultCompleteness, 'incomplete');
          await assert.rejects(cb.complete('Still incomplete.', []), CompletionBlockedError);
        } else {
          assert.equal(original.snapshot.resultCompleteness, 'complete');
          const image = original.snapshot.artifactRefs.find(ref => service.artifacts.get(ref).kind === 'image');
          assert.ok(image); assert.deepEqual(Buffer.from((await cb.readArtifact!(image)).image!.data, 'base64'), png);
          const before = queries;
          const complete = await cb.reconcile!(original.snapshot.executionId, signal);
          assert.equal(queries, before, 'already complete results require no query');
          await cb.complete('Verified the original delivered preview.', complete.snapshot.artifactRefs);
        }
      } catch (e) { workError = e; throw e; }
    });
    const origin = 'https://workflow.test';
    const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: origin, accounts: [account], piFactory: pi });
    const http = new CloudHttp(service, { publicUrl: origin });
    let socket: WebSocket | undefined; let journal: Journal | undefined; let engine: ConnectorEngine | undefined;
    const pending = new Set<Promise<void>>(); const protocolErrors: unknown[] = [];
    try {
      await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string'); const local = 'http://127.0.0.1:' + address.port;
      const project = service.createProject(actor, 'Recovery');
      const pairing = service.devices.pairing(actor.principalId, 'Recovery fixture');
      const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: id() });
      journal = new Journal(join(directory, 'connector.sqlite'), credentials.deviceId, true);
      const fetcher: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input)); assert.equal(url.origin, origin);
        if (init?.method === 'PUT' && (++puts === 1 || permanentFailure)) {
          if (failureMode === 'transport exception') throw new TypeError('private transport detail that must not escape');
          return new Response('temporary upstream failure', { status: 503 });
        }
        return fetch(new URL(url.pathname + url.search, local), init);
      };
      const artifacts = new CloudArtifacts(origin, credentials.deviceCredential, join(directory, 'workspace'), journal, 64 * 1024 * 1024, fetcher);
      const router: RouterPort = {
        status: async () => ({ State: 'Ready' }), listInstances: async () => [],
        describeCapabilities: async () => { discoveries++; return { CatalogHash: 'fixture', Operations: [{ Name: 'test_preview', Version: '1.0.0', Scope: 'Host', ParameterSchema: JSON.stringify({ type: 'object', properties: {}, additionalProperties: false }) }] }; },
        execute: async request => { dispatches++; return { RunId: request.runId, Status: 'Succeeded', Success: true, ErrorCode: '', ErrorDetail: '', Summary: 'Preview', CompilationPhase: 'None', CompileSucceeded: false, CompileDiagnostics: [], Effects: null, TargetInfo: null, TargetHandle: '', Warnings: [], Payload: { PngBase64: png.toString('base64'), Width: 1, Height: 1 } }; },
        sequence: async () => { throw new Error('Unexpected sequence'); }, compose: async () => { throw new Error('Unexpected compose'); }, getRun: async () => { throw new Error('Original raw output must be used'); }, cancelRun: async () => 'CancelAccepted',
      };
      router.call = async frame => ({ V: 3, Kind: 'Result', RequestId: frame.requestId, Execution: await router.execute((frame.execute as { run: Record<string, unknown> }).run) });
      engine = new ConnectorEngine(credentials.deviceId, journal, new RouterAdapter(credentials.deviceId, router, artifacts));
      socket = new WebSocket(local.replace('http:', 'ws:') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
      const channel = new DeviceSession({ credentials, cloudUrl: origin, connectorInstanceId: id(), engine }, text => socket!.send(text));
      socket.on('open', () => socket!.send(JSON.stringify(channel.hello())));
      socket.on('message', bytes => {
        const message = JSON.parse(bytes.toString()); if (message.kind === 'execution.query') queries++;
        const work = channel.receive(bytes.toString()).catch(e => { protocolErrors.push(e); }); pending.add(work); void work.finally(() => pending.delete(work));
      });
      socket.on('error', e => protocolErrors.push(e));
      await eventually(() => !!channel.epoch && service.devices.observed(credentials.deviceId).capabilities.routerStatus === 'Ready', 'Device did not connect');
      const target = { kind: 'router_local' as const, deviceId: credentials.deviceId };
      const conversation = service.createConversation(actor, project.projectId, { title: 'One original preview', selectedTarget: target });
      const intent: RunIntent = { clientRequestId: id(), intent: 'Check original artifact delivery.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
      const receipt = service.submit(actor, conversation.conversationId, intent);
      await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped', 'Model did not settle', 15_000);
      assert.ifError(workError); assert.deepEqual(protocolErrors, []);
      assert.equal(dispatches, 1); assert.equal(service.store.all('execution').length, 1);
      assert.doesNotMatch(JSON.stringify(service.store.all('execution')), /private transport detail/);
      assert.equal(queries, permanentFailure ? 2 : 1);
      const saved = service.store.require<RunRecord>('run', receipt.runId);
      assert.equal(saved.run.phase, permanentFailure ? 'recovery_required' : 'terminal');
      assert.equal(saved.run.outcome, permanentFailure ? null : 'succeeded');
      assert.ok(saved.metrics.timings?.reconciliation?.count);
      assert.equal(journal.get(original!.snapshot.executionId)!.snapshot.resultCompleteness, permanentFailure ? 'incomplete' : 'complete');
    } finally {
      socket?.terminate(); await Promise.all([...pending]); await engine?.drain(); await http.close(); journal?.close(); rmSync(directory, { recursive: true, force: true });
    }
  });
}
