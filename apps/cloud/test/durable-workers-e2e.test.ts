// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildModels, ExtensionGateStore, gateHashes, durableConversationId } from '@aimo/durable-host';
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, NodeExecutionEnv, BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { manifest } from '../../../packages/ext-aimo-workers/src/index.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';

const eventually = async (check: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 300; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error('worker condition did not settle');
};
test('Durable workers e2e: gated delegation, graph HTTP, abortTask control and restart identity', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(import.meta.dirname, '.workers-e2e-'));
  const sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', experience: false,
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@example.invalid' } }],
    piFactory: { history: () => [], open: async () => { throw new Error('legacy must not run'); } } });
  let ports: Awaited<ReturnType<typeof startCloudDurable>> | undefined, http: CloudHttp | undefined;
  const faux = fauxProvider({ models: [{ id: 'parent', reasoning: false }, { id: 'worker', reasoning: false }] }), registry = createModels(); registry.setProvider(faux.provider);
  const gateInputs = { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'worker-e2e', configuration: 'fixture' };
  const settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } },
    { package: '@aimo/ext-aimo-workers', version: '0.1.0', manifest }], defaultProfile: ['aimo-core', 'workers'] }));
  await new ExtensionGateStore(join(directory, 'extension-gates')).write({ name: manifest.name, version: manifest.version, hashes: gateHashes(gateInputs),
    results: { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: true } });
  const configuration = () => ({ sessions, dataDirectory: directory, settingsPath, gateInputs, load: loadDurableExtension,
    models: buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent' }, compaction: { provider: faux.provider.id, id: 'parent' }, workerFast: { provider: faux.provider.id, id: 'worker' } } }, { registry }),
    fixture: { async environment(context: { conversationId: string }) { return new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } }); } } });
  try {
    ports = await startCloudDurable(configuration()); http = new CloudHttp(sessions, { publicUrl: 'http://127.0.0.1:3000', durable: ports }); await http.listen(0);
    const address = http.server.address(); assert.ok(address && typeof address !== 'string'); const base = `http://127.0.0.1:${address.port}/api/v1`;
    const login = sessions.auth.createSession('owner'), actor = sessions.auth.authenticate('aimo_session=' + login.sessionId, undefined), project = sessions.createProject(actor, 'Workers');
    const conversation = await http.durable.create(actor, project.projectId, { title: 'Workers' });
    const parentId = durableConversationId(http.durable.durableId(conversation.conversationId));
    faux.setResponses(Array.from({ length: 10 }, () => async (transcript, _options, _state, model) => {
      if (model.id === 'worker') { await new Promise(resolve => setTimeout(resolve, 500)); return fauxAssistantMessage('worker done'); }
      return transcript.messages.some(message => message.role === 'toolResult') ? fauxAssistantMessage('Delegated.')
        : fauxAssistantMessage(fauxToolCall('aimo_delegate', { packages: [{ id: 'one', purpose: 'Analyze one', scope: [] }, { id: 'two', purpose: 'Analyze two', scope: [] }] }, { id: 'delegate' }), { stopReason: 'toolUse' });
    }));
    const receipt = await http.durable.submit(actor, conversation.conversationId, { clientRequestId: 'start', intent: 'Delegate two packages', boardId: project.defaultBoardId,
      expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    const context = { tenant: project.projectId, projectId: project.projectId, principalId: 'owner', conversationId: conversation.conversationId };
    await eventually(async () => (await ports!.workers!.read(context)).tasks.filter(task => task.kind === 'aimo.worker').length === 2);
    const response = await fetch(`${base}/conversations/${conversation.conversationId}/worker-tasks`, { headers: { Cookie: 'aimo_session=' + login.sessionId } });
    assert.equal(response.status, 200); const view = await response.json() as { tasks: { id: number; kind: string }[] };
    const task = view.tasks.find(value => value.kind === 'aimo.worker')!;
    const stop = await fetch(`${base}/runs/${receipt.runId}/workers/control`, { method: 'POST', headers: { Cookie: 'aimo_session=' + login.sessionId, 'X-CSRF-Token': actor.kind === 'user' ? actor.csrfToken : '', 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', taskIds: [String(task.id)] }) });
    assert.equal(stop.status, 200, await stop.text());
    await (await ports.runtime.harness.conversation(parentId, BACKGROUND_CONTEXT))!.waitForIdle(BACKGROUND_CONTEXT);
    const before = await ports.runtime.storage.scanConversations({}, 100, undefined, BACKGROUND_CONTEXT);
    const workersBefore = before.items.filter(value => !!value.owner).map(value => value.id);
    assert.equal(workersBefore.length, 2);
    await ports.close(); ports = undefined;
    ports = await startCloudDurable(configuration());
    const after = await ports.runtime.storage.scanConversations({}, 100, undefined, BACKGROUND_CONTEXT);
    assert.deepEqual(after.items.filter(value => !!value.owner).map(value => value.id), workersBefore);
    assert.equal((await ports.workers!.read(context)).tasks.length, 0);
  } finally { await ports?.close(); await http?.close(); await sessions.close(); await rm(directory, { recursive: true, force: true }); }
});
