// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Probe the packaged runtime with isolated state and an authenticated fixture device.
// Never opens the production database, model configuration or a Windows pipe.
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID as id } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const release = resolve(process.argv[2] ?? '.');
const load = file => import(pathToFileURL(join(release, file)).href);
const { AiMoSessionService } = await load('apps/cloud/dist/sessions.js');
const { CloudHttp } = await load('apps/cloud/dist/http.js');
const { credentialHash } = await load('apps/cloud/dist/auth.js');
const { projectTranscript } = await load('apps/cloud/dist/pi.js');
const require = createRequire(join(release, 'apps/cloud/package.json'));
const { SessionManager } = await load('node_modules/@earendil-works/pi-coding-agent/dist/index.js');
const WebSocket = require('ws');
const directory = mkdtempSync(join(tmpdir(), 'aimo-release-behavior-'));
const actor = { kind: 'user', principalId: 'release-probe', sessionId: '', csrfToken: '' };
let failure; let tested = false; let socket; let target;
const factory = {
  history: projectTranscript,
  open: async options => {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, '');
    const manager = SessionManager.open(options.transcriptPath, dirname(options.transcriptPath), options.workingDirectory);
    return { abort: async () => {}, dispose() {}, prompt: async (text, context) => {
      manager.appendCustomEntry('aimo.run', { runId: context.runId });
      manager.appendMessage({ role: 'user', content: text, timestamp: Date.now() });
      options.callbacks.syncHistory();
      try {
        const cb = options.callbacks;
        assert.ok(cb.todo, 'Task progress must remain enabled');
        await cb.todo('plan', { action: 'create', subject: 'Synthetic release probe', delivery: 'response' });
        const observation = await cb.discover();
        const reference = observation.targetReferences?.find(value => value.target.kind === 'host_selector' && value.target.scope === 'GhDocument');
        assert.ok(reference, 'Compiled Cloud must expose validated targetReferences');
        const pending = cb.requestInput([{ questionId: 'target', kind: 'target', prompt: 'Synthetic target choice', required: true, targets: [target] }]);
        const input = service.getRun(actor, context.runId).run.inputRequest;
        service.answer(actor, context.runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'target', kind: 'target', target }] });
        await pending;
        const focused = await cb.discover(reference.targetRef);
        assert.equal(focused.selectedTargetRef, reference.targetRef);
        assert.equal((await cb.toolSurface()).targetRef, reference.targetRef);
        assert.equal(service.progress.messages(context.conversationId)[0].taskPlan.steps.length, 1);
        await cb.todo('finish-probe-plan', { action: 'clear', reason: 'Synthetic control-path probe finished; no host deliverable requested.' });
        await cb.complete('Synthetic target switch and task progress coexist.', []);
        tested = true;
      } catch (error) { failure = error; throw error; }
    } };
  },
};
const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', skillManifest: resolve(process.argv[3] ?? join(release, 'skills/manifest.json')), accounts: [{ principalId: actor.principalId, accountName: 'probe', displayName: 'Probe', credentialHash: credentialHash(id()) }], taskProgress: true, piFactory: factory });
const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
const until = async test => { const end = Date.now() + 10000; while (!test()) { if (Date.now() > end) throw new Error('Release probe timed out'); await delay(20); } };
try {
  await http.listen(0);
  const pair = service.devices.pairing(actor.principalId, 'Synthetic device');
  const credentials = service.devices.pair({ pairingId: pair.pairingId, pairingCode: pair.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'release-probe' });
  const host = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'Host' };
  target = { ...host, scope: 'GhDocument', documentId: id() };
  let epoch;
  socket = new WebSocket('ws://127.0.0.1:' + http.server.address().port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('error', error => { failure = error; });
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.kind === 'error') failure = new Error('Fixture device rejected: ' + (message.payload?.code ?? message.code ?? 'unknown'));
    if (message.kind === 'welcome') epoch = message.connectionEpoch;
    if (message.kind === 'discovery.request') {
      const observedAt = new Date().toISOString();
      socket.send(JSON.stringify({ schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind: 'discovery.result', commandId: message.commandId, sentAt: observedAt, payload: {
        targets: { deviceId: credentials.deviceId, observedAt, completeness: 'complete', targets: [host, target].map(target => ({ target, availability: 'Ready', displayName: 'Synthetic target', observation: { state: 'available', observedAt } })) },
        capabilities: { deviceId: credentials.deviceId, observedAt, completeness: 'complete', catalogHash: 'sha256:' + '0'.repeat(64), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['GhCode'], supportsHostContinuation: false },
      } }));
    }
  });
  await until(() => failure || service.devices.observed(credentials.deviceId).targets.targets.length);
  if (failure) throw failure;
  const project = service.createProject(actor, 'Synthetic probe');
  const conversation = service.createConversation(actor, project.projectId, { title: 'Synthetic probe', selectedTarget: host });
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Verify control paths only', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await until(() => failure || service.getRun(actor, receipt.runId).modelState === 'stopped');
  if (failure) throw failure;
  assert.ok(tested); assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
  assert.equal(service.store.all('execution').length, 0);
  console.log(JSON.stringify({ release, targetReferences: true, boundHostToDocument: true, taskProgress: true, completed: true, hostExecutions: 0 }));
} finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
