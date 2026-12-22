// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { AimoExecuteInputSchema, type ExecutionIntent } from '@aimo/host-api';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { createRegistry, defineExtension, defineTask, defineTool, Harness, MemoryStorage, section } from '../../../packages/durable-host/test/pi-support.js';
import { createModels } from '../../../packages/durable-host/test/pi-support.js';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '../../../packages/durable-host/test/pi-support.js';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { CachedHostTargets } from '../src/host/cached-targets.js';
import { ConversationGate, success } from '../src/host/conversation-gate.js';
import { DurableExecutionLinks, type TrackerInput } from '../src/host/durable-links.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';

test('P23: a full Durable faux conversation switches targets, admits writes with or without bases and continues after errors without discovery', async () => {
  const input = discovery(2);
  for (const [index, document] of input.observations[0]!.targets.targets.entries()) document.filePath = `D:\\Fixture\\document-${index}.3dm`;
  const f = fixture(input);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const intents: ExecutionIntent[] = [];
  const references = new Map<string, string>();
  const tracker = defineTask<TrackerInput, { phase: 'await' }, void>({
    name: 'aimo.host-execution', version: 1, initial: () => ({ phase: 'await' }),
    phases: { await: async () => {} }, abort: async () => {},
  });
  let admission: HostAdmissionService;
  let promptHash = '';
  registry.install(defineExtension({ name: 'snapshot-fixture', tasks: [tracker],
    sections: [section('host_snapshot', async () => {
      const data = value(await f.service.contextData(context));
      assert.equal(data.snapshot.document.contentHash, promptHash);
      return data.pages.find(page => page.path === '/aimo/conversation/aimo.host_snapshot.jsonl')!.content;
    })],
    tools: [defineTool({ name: 'aimo_execute', description: 'Admit an explicit target call.', parameters: AimoExecuteInputSchema,
      async execute(input, api) {
        const prepared = await admission.prepare(context, { taskId: String(api.taskId), callId: api.callId }, input);
        const result = prepared.ok ? await admission.admit(context, prepared.value) : prepared;
        return { output: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: !result.ok };
      },
    })],
  }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry,
    settings: { compaction: { enabled: false }, retry: { enabled: false } },
  }, BACKGROUND_CONTEXT);
  let links: ExecutionLinkReconciler | undefined;
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: {
      provider: faux.getModel().provider, modelId: faux.getModel().id,
    } } });
    const original = value(await f.service.build(context));
    const bytes = JSON.stringify(original);
    promptHash = original.document.contentHash;
    for (const target of original.targets) f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
    let discoveryRequests = 0;
    f.dependencies.discover = async () => { discoveryRequests++; throw new Error('Unexpected steady-state discovery'); };
    const gateway = {
      observed: () => structuredClone(f.input.observations[0]!),
      discover: async () => { discoveryRequests++; throw new Error('Legacy discovery must not run'); },
    };
    const targets = new CachedHostTargets(f.service, gateway);
    const ledger = new ExecutionIdentityLedger(f.store, 'pair');
    const bridge = new DurableExecutionLinks(harness, tracker, id => references.get(id)!, () => root.id, () => BACKGROUND_CONTEXT);
    links = new ExecutionLinkReconciler(ledger, bridge, error => { throw error; });
    await links.start();
    admission = new HostAdmissionService({ authorize: () => success(undefined), device: () => success(undefined), execution: () => success(undefined) },
      new ConversationGate(), ledger, links, {
        target: (actor, ref, write) => targets.resolve(actor, ref, write),
        discovery: () => gateway.observed(),
        scope: async () => success(structuredClone(f.scope)),
        scopeCurrent: () => success(structuredClone(f.scope)),
        receipt: async () => undefined, code: async () => { throw new Error('Unexpected code read'); },
        commitIntent: (actor, intent) => bridge.commitIntent(actor, intent),
        createExecution(_actor, intent) {
          intents.push(structuredClone(intent));
          const executionId = `execution-${intents.length}`;
          references.set(executionId, intent.input.targetRef);
          f.store.put('execution', executionId, { executionId });
          return executionId;
        },
      });
    for (const target of f.input.observations[0]!.targets.targets) {
      if (target.target.kind === 'host_selector') target.target.targetGeneration = 9;
    }
    const call = (ref: string, basis: boolean) => ({ targetRef: ref, call: {
      kind: 'operation', name: 'save', version: '1', parameters: {}, ...(basis ? { expectedGeneration: 0 } : {}),
    } });
    const [first, second] = original.targets;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_execute', call(first!.targetRef, true), { id: 'first' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('aimo_execute', call(second!.targetRef, true), { id: 'second' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('aimo_execute', call(first!.targetRef, false), { id: 'missing-basis' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('aimo_execute', call('unknown', true), { id: 'unknown-target' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('The writes were admitted; the unknown target was refused.'),
    ]);
    assert.equal((await (await root.submit({ type: 'input', content: 'Save both observed documents.' }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(faux.state.callCount, 5);
    // A write without a generation basis is admitted too (writes need no basis), so three intents are prepared.
    assert.equal(intents.length, 3);
    assert.deepEqual(intents.slice(0, 2).map(intent => (intent.normalizedCommand as { saveDestinations: unknown }).saveDestinations),
      original.targets.map(target => [{ step: 0, path: `d:/fixture/${target.documentId}.3dm`, implicit: true }]));
    const commands = intents.slice(0, 2).map(({ normalizedCommand }) => {
      assert.ok(normalizedCommand && typeof normalizedCommand === 'object' && !Array.isArray(normalizedCommand));
      return normalizedCommand.call;
    });
    assert.deepEqual(commands, original.targets.map(() => ({
      kind: 'operation', name: 'save', version: '1', parameters: {}, expectedGeneration: 0, afterReceipt: null,
    })));
    const results = (await root.context(BACKGROUND_CONTEXT)).messages.filter(message => message.role === 'toolResult');
    assert.equal(results.length, 4);
    assert.doesNotMatch(JSON.stringify(results), /generation_basis_missing/);
    assert.match(JSON.stringify(results), /target_unknown/);
    assert.equal(discoveryRequests, 0);
    assert.equal(f.calls, 1);
    assert.equal(JSON.stringify(value(await f.service.read(context))), bytes);
  } finally { await links?.close(); await harness.close(BACKGROUND_CONTEXT); f.close(); }
});

test('E24: offline admission reaches the model as device_offline and the conversation accepts the next input', async () => {
  const input = discovery(); input.devices[0]!.connectionState = 'offline';
  const f = fixture(input);
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  const registry = createRegistry();
  const ledger = new ExecutionIdentityLedger(f.store, 'offline-pair');
  const links = new ExecutionLinkReconciler(ledger, {} as import('@aimo/host-api').DurableLinkBridge);
  let creates = 0;
  const admission = new HostAdmissionService({ authorize: () => success(undefined), device: () => success(undefined), execution: () => success(undefined) },
    new ConversationGate(), ledger, links, {
      target: (actor, ref, write) => new CachedHostTargets(f.service, { observed: () => input.observations[0]! }).resolve(actor, ref, write),
      scope: async () => success(f.scope), receipt: async () => undefined, code: async () => '', commitIntent: async () => {},
      createExecution: () => { creates++; return 'unexpected'; },
    });
  f.dependencies.deviceOnline = async () => false;
  registry.install(defineExtension({ name: 'offline-test', tools: [defineTool({ name: 'aimo_execute', description: 'Execute', parameters: AimoExecuteInputSchema,
    async execute(call, api) {
      const intent = await admission.prepare(context, { taskId: String(api.taskId), callId: api.callId }, call);
      const result = intent.ok ? await admission.admit(context, intent.value) : intent;
      return { isError: !result.ok, output: [{ type: 'text', text: JSON.stringify(result) }] };
    },
  })] }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings: { compaction: { enabled: false }, retry: { enabled: false } } }, BACKGROUND_CONTEXT);
  try {
    const snapshot = value(await f.service.build(context)); const target = snapshot.targets[0]!;
    f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
    const rows = value(await f.service.contextData(context)).pages.find(page => page.path.endsWith('aimo.host_snapshot.jsonl'))!.content;
    assert.match(rows, /"availability":"offline"/);
    assert.ok(rows.split('\n').map(row => row && JSON.parse(row)).some(row => row?.targetRef === target.targetRef && row.availability === 'offline'));
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef: target.targetRef, call: { kind: 'operation', name: 'save', version: '1', parameters: {}, expectedGeneration: 0 } }), { stopReason: 'toolUse' }),
      transcript => { assert.match(JSON.stringify(transcript.messages), /device_offline/); return fauxAssistantMessage('Device offline; waiting for your next input.'); },
      fauxAssistantMessage('Next input accepted.'),
    ]);
    assert.equal((await (await root.submit({ type: 'input', content: 'Save.' }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal((await (await root.submit({ type: 'input', content: 'Try another task.' }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(faux.state.callCount, 3); assert.equal(creates, 0); assert.equal(ledger.links().length, 0);
  } finally { await harness.close(BACKGROUND_CONTEXT); f.close(); }
});
