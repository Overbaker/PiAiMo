// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { it } from 'node:test';
import fc from 'fast-check';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import {
  AgentDoc, AssistantEntry, defineDoc, defineExtension, defineTask, GenerationTask, Harness,
  hook, LiveDoc, ToolTask, wrapSection,
} from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import type { Conversation } from '@earendil-works/pi-durable';
import {
  ConversationComposition, ExtensionGateStore, ExtensionProfileDoc, ExtensionRegistry,
  ExtensionSettingsFile, gateHashes, validGate,
} from '../src/composition/index.js';
import type { ExtensionGateRecord, ExtensionSettings, InstalledExtension } from '../src/composition/index.js';
import { context, inputs, installed, memoryHost } from './composition-helpers.js';
import { withDirectory } from './helpers.js';

const core = installed('aimo-core', 0);
const optional = installed('optional', 10);
const profile = ['aimo-core', 'optional'];

function gate(entry = optional): ExtensionGateRecord {
  return {
    name: entry.manifest.name, version: entry.manifest.version, hashes: gateHashes(inputs),
    results: { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: false,
      medianRatios: { parentTurns: 1.05, outputTokens: 1, deliveryTime: 0.8 } },
  };
}

function config(defaultProfile: readonly string[] = ['aimo-core'], entries = [core, optional]): ExtensionSettings {
  return { installed: entries.map(entry => ({ package: `@aimo/ext-${entry.manifest.name}`, version: entry.manifest.version, manifest: entry.manifest })), defaultProfile };
}

function task(version = 1, migrate = false) {
  return defineTask<null, { phase: 'run' }, null>({
    name: 'optional.task', version, initial: () => ({ phase: 'run' }),
    ...(migrate ? { migrate: () => ({ input: null, checkpoint: { phase: 'run' as const } }) } : {}),
    phases: { run: async (_task, runtime, ctx) => {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), ctx);
    } },
    abort: async (_task, runtime, ctx) => {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx);
    },
  });
}

async function selection(conversation: Conversation) {
  const names = (await conversation.agent(context)).extensions.map(extension => extension.name);
  assert.equal(names[0], CodingTools.name);
  return names.slice(1);
}

it('P15: same exact ordered profile yields the same tools, sections, hooks and prompt bytes in any install order', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async reverse => {
    const hooked = installed('hooked', 20, {}, { hooks: [hook(GenerationTask, {})], wraps: [wrapSection('aimo-core', section => ({ ...section, render: () => 'wrapped core' }))] });
    const entries = [core, optional, hooked];
    const a = await memoryHost(reverse ? [...entries].reverse() : entries);
    const b = await memoryHost(reverse ? entries : [...entries].reverse());
    try {
      const snapshots: unknown[] = [];
      for (const host of [a, b]) {
        const composition = new ConversationComposition(host.registry, () => ['aimo-core', 'hooked', 'optional']);
        const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' }, agent: host.model });
        const agent = await conversation.agent(context);
        const rendered = await Promise.all(agent.sections.map(section => section.render({ conversationId: conversation.id, agent, env: undefined, shown: {}, read: host.harness }, context)));
        snapshots.push({ names: agent.extensions.map(extension => extension.name), tools: agent.tools.map(tool => tool.name), sections: agent.sections.map(section => section.key), hooks: agent.extensions.flatMap(extension => extension.hooks ?? []).map(hook => hook.task), rendered });
        host.faux.setResponses([request => { snapshots.push(getCurrentSystemPrompt(request.messages)); return fauxAssistantMessage('done'); }]);
        await (await conversation.submit({ type: 'input', content: 'hello' }, context)).wait(context);
      }
      assert.deepEqual(snapshots[0], snapshots[2]);
      assert.equal(snapshots[1], snapshots[3]);
    } finally { await a.harness.close(context); await b.harness.close(context); }
  }), { seed: 1515, numRuns: 12 });
});

it('P16: startup sorting, project profiles and default-only reload preserve existing selections', () => withDirectory(async directory => {
  const path = join(directory, 'extensions.json');
  const gates = new ExtensionGateStore(join(directory, 'extension-gates'));
  await gates.write(gate());
  await writeFile(path, JSON.stringify(config(['optional', 'aimo-core'])));
  const settings = await ExtensionSettingsFile.open({ path, gates, gateInputs: inputs, load: descriptor => [core, optional].find(entry => entry.manifest.name === descriptor.manifest.name)! });
  assert.deepEqual(settings.defaultProfile, profile);
  const host = await memoryHost([core, optional]);
  const composition = new ConversationComposition(host.registry, () => settings.defaultProfile);
  try {
    const old = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    const project = await composition.create(host.harness, { ownership: { kind: 'ownerless' }, projectProfile: ['aimo-core'] });
    await writeFile(path, JSON.stringify(config()));
    await settings.reloadDefaultProfile();
    const newer = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    assert.deepEqual(await selection(old), profile);
    assert.deepEqual(await selection(project), ['aimo-core']);
    assert.deepEqual(await selection(newer), ['aimo-core']);
    await writeFile(path, JSON.stringify(config(profile, [core, installed('optional', 10, { version: '2.0.0' })])));
    await assert.rejects(settings.reloadDefaultProfile(), /restart/);
    assert.deepEqual(settings.defaultProfile, ['aimo-core']);
    await writeFile(path, '{broken');
    await assert.rejects(settings.reloadDefaultProfile());
    await writeFile(path, JSON.stringify(config(profile)));
    await settings.reloadDefaultProfile();
    assert.deepEqual(settings.defaultProfile, profile);
    const approved = installed('approved-later', 20);
    const otherRegistry = new ExtensionRegistry([core, optional, approved]);
    await host.harness.close(context);
    const reopened = await Harness.open(host.storage, { settings: { progress: { persistWithinMs: 0 } }, models: host.models, registry: otherRegistry.reader }, context);
    try {
      assert.deepEqual(await selection((await reopened.conversation(old.id, context))!), profile);
    } finally { await reopened.close(context); }
  } finally { await host.harness.close(context); }
}));

it('P16: concurrent expectedRevision updates are atomic and reject unapproved/core-free profiles', async () => {
  const host = await memoryHost([core, optional]);
  const composition = new ConversationComposition(host.registry, () => profile);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    for (const extensions of [['optional'], ['optional', 'aimo-core'], ['aimo-core', 'unknown'], ['aimo-core', 'optional', 'optional']]) {
      await assert.rejects(composition.change(conversation, { expectedRevision: 0, extensions }));
    }
    const results = await Promise.allSettled([
      composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] }),
      composition.change(conversation, { expectedRevision: 0, extensions: profile }),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal((await host.harness.snapshot(ExtensionProfileDoc, conversation.id, context))?.revision, 1);
    await assert.rejects(composition.change(conversation, { expectedRevision: -1, extensions: profile }), /expectedRevision/);
  } finally { await host.harness.close(context); }
});

it('P16: SIGHUP reports failed reloads without publishing changes and detaches cleanly', () => withDirectory(async directory => {
  const path = join(directory, 'extensions.json');
  const gates = new ExtensionGateStore(join(directory, 'extension-gates'));
  await writeFile(path, JSON.stringify(config()));
  const settings = await ExtensionSettingsFile.open({ path, gates, gateInputs: inputs, load: entry => [core, optional].find(candidate => candidate.manifest.name === entry.manifest.name)! });
  const signals = new EventEmitter();
  let report!: (error: unknown) => void;
  const reported = new Promise<unknown>(resolve => { report = resolve; });
  const detach = settings.bindSighup(signals, report);
  await writeFile(path, JSON.stringify(config(profile)));
  signals.emit('SIGHUP');
  assert.match(String(await reported), /Missing/);
  assert.deepEqual(settings.defaultProfile, ['aimo-core']);
  detach();
  assert.equal(signals.listenerCount('SIGHUP'), 0);
}));

it('P17: removal is refused for pi.live pending/running slots and for recovering tool tasks absent from pi.live', async () => {
  const host = await memoryHost([core, optional]);
  const composition = new ConversationComposition(host.registry, () => profile);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    for (const status of ['pending', 'running'] as const) {
      await conversation.commit(async tx => { (await tx.doc(LiveDoc, conversation.id)).tools = [{ callId: 'sequential', name: 'optional_tool', status }]; }, context);
      await assert.rejects(composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] }), /pending or running/);
    }
    await conversation.commit(async tx => { delete (await tx.doc(LiveDoc, conversation.id)).tools; }, context);
    const assistant = await conversation.commit(tx => tx.appendEntry(AssistantEntry, conversation.id, {
      model: [fauxAssistantMessage([fauxToolCall('optional_tool', {}, { id: 'recover-call' })])],
    }), context);
    await conversation.commit(tx => tx.createTask(ToolTask, { assistant: assistant.id, callId: 'recover-call' }, { ownership: { kind: 'conversation' } }), context);
    await assert.rejects(composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] }), /pending tool call/);
    assert.deepEqual(await selection(conversation), profile);
    assert.equal((await host.harness.snapshot(ExtensionProfileDoc, conversation.id, context))?.revision, 0);
  } finally { await host.harness.close(context); }
});

it('P17: enable/disable removes tools, sections, hooks and wrappers while retaining documents and entries', async () => {
  let hookCalls = 0;
  const sticky = defineDoc({ checkpointWhen: () => false, kind: 'optional.sticky', version: 1, scope: 'conversation', history: 'latest', fork: 'current', initial: () => ({ value: 'retained' }) });
  const extension = installed('optional', 10, {}, {
    hooks: [hook(GenerationTask, { beforeRequest: () => { hookCalls++; return undefined; } })],
    wraps: [wrapSection('aimo-core', section => ({ ...section, render: () => 'optional wrapper' }))],
  });
  const host = await memoryHost([core, extension]);
  const composition = new ConversationComposition(host.registry, () => profile);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' }, agent: host.model, init: async (tx, id) => { await tx.doc(sticky, id); } });
    const requests: { tools: string[]; prompt: string }[] = [];
    host.faux.setResponses(Array.from({ length: 3 }, () => request => {
      requests.push({ tools: getCurrentTools(request.messages).map(tool => tool.name), prompt: getCurrentSystemPrompt(request.messages) });
      return fauxAssistantMessage('done');
    }));
    await (await conversation.submit({ type: 'input', content: 'enabled' }, context)).wait(context);
    await composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] });
    await (await conversation.submit({ type: 'input', content: 'disabled' }, context)).wait(context);
    assert.equal(hookCalls, 1);
    assert.deepEqual(requests[1]!.tools, ['read', 'write', 'edit', 'bash', 'aimo-core_tool']);
    assert.doesNotMatch(requests[1]!.prompt, /optional/);
    assert.equal((await host.harness.snapshot(sticky, conversation.id, context))?.value, 'retained');
    const entries = await conversation.entries({}, 100, undefined, context);
    assert.ok(entries.items.some(entry => entry.model?.some(message => message.role === 'assistant')));
    await composition.change(conversation, { expectedRevision: 1, extensions: profile });
    await (await conversation.submit({ type: 'input', content: 'enabled again' }, context)).wait(context);
    assert.equal(hookCalls, 2);
    assert.deepEqual(requests[2]!.tools, ['read', 'write', 'edit', 'bash', 'aimo-core_tool', 'optional_tool']);
    assert.match(requests[2]!.prompt, /optional wrapper/);
  } finally { await host.harness.close(context); }
});

it('P17: pending extension tasks allow disable, block uninstall/upgrade, and continue with migrated definitions across reopen', async () => {
  const oldTask = task();
  const doc = defineDoc({ checkpointWhen: () => false, kind: 'optional.state', version: 1, scope: 'session', initial: () => ({ value: 1 }) });
  const old = { ...installed('optional', 10, {}, { tasks: [oldTask] }), documents: [doc] };
  const host = await memoryHost([core, old]);
  const composition = new ConversationComposition(host.registry, () => profile);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    const id = await conversation.commit(tx => tx.createTask(oldTask, null, { ownership: { kind: 'conversation' }, background: true }), context);
    await composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] });
    await assert.rejects(host.registry.uninstall('optional', host.harness), /pending work/);
    const newer = { ...old, manifest: { ...old.manifest, version: '2.0.0' } };
    await assert.rejects(host.registry.replace(newer, host.harness), /continues/);
    const compatible = { ...newer, manifest: { ...newer.manifest, continues: ['1.0.0'] } };
    await assert.rejects(host.registry.replace({ ...compatible, extension: defineExtension({ name: 'optional' }) }, host.harness), /task/);
    await assert.rejects(host.registry.replace({ ...compatible, documents: [] }, host.harness), /document/);
    await assert.rejects(host.registry.replace({ ...compatible, extension: { ...old.extension, tasks: [task(2)] } }, host.harness), /migrate task/);
    const migratedDoc = defineDoc({ checkpointWhen: () => false, kind: 'optional.state', version: 2, scope: 'session', initial: () => ({ value: 2 }), migrate: value => ({ value: Number(value.value) }) });
    const upgraded: InstalledExtension = { ...compatible, documents: [migratedDoc], extension: { ...old.extension, tasks: [task(2, true)] } };
    await host.registry.replace(upgraded, host.harness);
    assert.deepEqual(host.registry.reader.snapshot().installed().map(extension => extension.name), [CodingTools.name, ...profile]);
    await host.harness.close(context);
    const reopened = await Harness.open(host.storage, { settings: { progress: { persistWithinMs: 0 } }, models: host.models, registry: host.registry.reader }, context);
    try {
      assert.deepEqual(await selection((await reopened.conversation(conversation.id, context))!), ['aimo-core']);
      const completed = await reopened.waitForTask(id, context);
      assert.equal(completed.state.outcome.status, 'completed');
      assert.equal(completed.version, 2);
    } finally { await reopened.close(context); }
  } finally { await host.harness.close(context); }
});

it('P17: a running call keeps its started implementation while the next call uses the compatible upgrade', { timeout: 10_000 }, async () => {
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const versions: number[] = [];
  const old = installed('optional', 10);
  const originalTool = old.extension.tools![0]!;
  const running = { ...old, extension: { ...old.extension, tools: [{ ...originalTool, execute: async () => {
    start();
    await blocked;
    versions.push(1);
    return { output: [{ type: 'text' as const, text: 'old call' }] };
  } }] } };
  const host = await memoryHost([core, running]);
  const composition = new ConversationComposition(host.registry, () => profile);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' }, agent: host.model });
    host.faux.setResponses([
      fauxAssistantMessage([fauxToolCall('optional_tool', {})], { stopReason: 'toolUse' }), fauxAssistantMessage('first done'),
      fauxAssistantMessage([fauxToolCall('optional_tool', {})], { stopReason: 'toolUse' }), fauxAssistantMessage('second done'),
    ]);
    const submission = await conversation.submit({ type: 'input', content: 'first' }, context);
    await Promise.race([started, submission.wait(context).then(() => { throw new Error('Tool call did not start'); })]);
    await assert.rejects(composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] }), /pending or running/);
    const newer = { ...old, manifest: { ...old.manifest, version: '2.0.0' }, extension: {
      ...old.extension, tools: [{ ...originalTool, execute: async () => {
        versions.push(2);
        return { output: [{ type: 'text' as const, text: 'new call' }] };
      } }],
    } };
    await assert.rejects(host.registry.replace(newer, host.harness), /continues/);
    await host.registry.replace({ ...newer, manifest: { ...newer.manifest, continues: ['1.0.0'] } }, host.harness);
    release();
    await submission.wait(context);
    await (await conversation.submit({ type: 'input', content: 'second' }, context)).wait(context);
    assert.deepEqual(versions, [1, 2]);
    await composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] });
    assert.deepEqual(await selection(conversation), ['aimo-core']);
  } finally { release(); await host.harness.close(context); }
});

it('P17: task scan paginates beyond the first 100 pending calls', async () => {
  const host = await memoryHost([core, optional]);
  const composition = new ConversationComposition(host.registry, () => profile);
  try {
    const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
    const calls = Array.from({ length: 101 }, (_, index) => fauxToolCall(index === 100 ? 'optional_tool' : 'aimo-core_tool', {}, { id: `call-${index}` }));
    const assistant = await conversation.commit(tx => tx.appendEntry(AssistantEntry, conversation.id, { model: [fauxAssistantMessage(calls)] }), context);
    await conversation.commit(async tx => {
      for (const call of calls) await tx.createTask(ToolTask, { assistant: assistant.id, callId: call.id }, { ownership: { kind: 'conversation' } });
    }, context);
    await assert.rejects(composition.change(conversation, { expectedRevision: 0, extensions: ['aimo-core'] }), /pending tool call/);
    assert.deepEqual(await selection(conversation), profile);
  } finally { await host.harness.close(context); }
});

it('P17: an admission after inspect is still seen before registry replacement', async () => {
  const definition = task();
  const entry = installed('optional', 10, {}, { tasks: [definition] });
  const host = await memoryHost([core, entry]);
  try {
    const conversation = await new ConversationComposition(host.registry, () => profile).create(host.harness, { ownership: { kind: 'ownerless' } });
    const duringInspect: Pick<Harness, 'inspect' | 'commit'> = {
      inspect: async ctx => {
        const snapshot = await host.harness.inspect(ctx);
        await conversation.commit(tx => tx.createTask(definition, null, { ownership: { kind: 'conversation' } }), ctx);
        return snapshot;
      },
      commit: host.harness.commit.bind(host.harness),
    };
    await assert.rejects(host.registry.replace({ ...entry, manifest: { ...entry.manifest, version: '2.0.0' } }, duringInspect), /continues/);
    assert.equal(host.registry.installed[1]!.manifest.version, '1.0.0');
  } finally { await host.harness.close(context); }
});

it('P17: bounded random enable/disable selections persist exactly without optional residue', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 10 }), async choices => {
    const host = await memoryHost([core, optional]);
    const composition = new ConversationComposition(host.registry, () => ['aimo-core']);
    try {
      const conversation = await composition.create(host.harness, { ownership: { kind: 'ownerless' } });
      for (const [revision, enabled] of choices.entries()) {
        const extensions = enabled ? profile : ['aimo-core'];
        await composition.change(conversation, { expectedRevision: revision, extensions });
        const agent = await conversation.agent(context);
        assert.deepEqual(agent.extensions.map(extension => extension.name), [CodingTools.name, ...extensions]);
        assert.deepEqual(agent.tools.map(tool => tool.name), ['read', 'write', 'edit', 'bash', ...(enabled ? ['aimo-core_tool', 'optional_tool'] : ['aimo-core_tool'])]);
        assert.deepEqual(agent.sections.map(section => section.key), extensions);
        assert.deepEqual((await host.harness.snapshot(AgentDoc, conversation.id, context))?.extensions, [CodingTools.name, ...extensions]);
      }
    } finally { await host.harness.close(context); }
  }), { seed: 1717, numRuns: 30 });
});

it('P20: gates bind exact version and every input; metrics, parity, safety and all-feature exception are checked', () => {
  const record = gate();
  assert.equal(validGate(record, optional.manifest, gateHashes(inputs)), true);
  for (const patch of [
    { coreVersion: '2.0.0' }, { runtimePins: { 'pi-durable': '1.0.5' } },
    { fixtureSet: ['changed'] }, { configuration: { thinking: 'medium' } },
  ]) assert.equal(validGate(record, optional.manifest, gateHashes({ ...inputs, ...patch })), false);
  assert.equal(validGate(record, { ...optional.manifest, version: '1.0.1' }, gateHashes(inputs)), false);
  for (const results of [
    { ...record.results, safetyViolations: 1 }, { ...record.results, parityPassed: false },
    { ...record.results, deliveryPassed: false }, { ...record.results, medianRatios: undefined },
    ...['parentTurns', 'outputTokens', 'deliveryTime'].flatMap(key => [1.09, -1, NaN].map(value => ({ ...record.results, medianRatios: { ...record.results.medianRatios, [key]: value } }))),
  ]) assert.equal(validGate({ ...record, results }, optional.manifest, gateHashes(inputs)), false);
  assert.equal(validGate({ ...record, results: { ...record.results, everyTaskUsesFeature: true, medianRatios: undefined } }, optional.manifest, gateHashes(inputs)), true);
  assert.deepEqual(gateHashes({ ...inputs, configuration: { a: 1, b: 2 } }), gateHashes({ ...inputs, configuration: { b: 2, a: 1 } }));
});

it('P20: missing, failing and stale gates refuse default placement and leave reload/registry unchanged', () => withDirectory(async directory => {
  const path = join(directory, 'extensions.json');
  const gates = new ExtensionGateStore(join(directory, 'extension-gates'));
  await writeFile(path, JSON.stringify(config()));
  const settings = await ExtensionSettingsFile.open({ path, gates, gateInputs: inputs, load: descriptor => [core, optional].find(entry => entry.manifest.name === descriptor.manifest.name)! });
  await writeFile(path, JSON.stringify(config(profile)));
  await assert.rejects(settings.reloadDefaultProfile(), /Missing/);
  await gates.write({ ...gate(), results: { ...gate().results, parityPassed: false } });
  await assert.rejects(settings.reloadDefaultProfile(), /Invalid/);
  assert.deepEqual(settings.defaultProfile, ['aimo-core']);
  await gates.write(gate());
  await settings.reloadDefaultProfile();
  assert.ok(JSON.parse(await readFile(join(directory, 'extension-gates/optional-1.0.0.json'), 'utf8')));
  const host = await memoryHost([core, optional]);
  try {
    const newer = installed('optional', 10, { version: '2.0.0' });
    await assert.rejects(settings.registry.replace(newer, host.harness), /Missing/);
    assert.equal(settings.registry.installed[1]!.manifest.version, '1.0.0');
    await gates.write(gate(newer));
    await settings.registry.replace(newer, host.harness);
    assert.equal(settings.registry.installed[1]!.manifest.version, '2.0.0');
    await assert.rejects(settings.registry.replace(installed('aimo-core', 0, { version: '2.0.0' }), host.harness), /Invalid/);
    await assert.rejects(settings.registry.uninstall('optional', host.harness), /unapproved/);
    await assert.rejects(settings.registry.uninstall('aimo-core', host.harness), /aimo-core/);
  } finally { await host.harness.close(context); }
}));

it('P20: a concurrent reload cannot publish a profile gated against the pre-upgrade version', () => withDirectory(async directory => {
  const auxiliary = installed('auxiliary', 20);
  const entries = [core, optional, auxiliary];
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  class BlockingGates extends ExtensionGateStore {
    hold = false;
    override async require(...args: Parameters<ExtensionGateStore['require']>): Promise<void> {
      if (this.hold && args[0].name === 'auxiliary') {
        start();
        await blocked;
        this.hold = false;
      }
      await super.require(...args);
    }
  }
  const gates = new BlockingGates(join(directory, 'extension-gates'));
  await gates.write(gate(auxiliary));
  await gates.write(gate());
  const path = join(directory, 'extensions.json');
  await writeFile(path, JSON.stringify(config(['aimo-core', 'auxiliary'], entries)));
  const settings = await ExtensionSettingsFile.open({ path, gates, gateInputs: inputs, load: descriptor => entries.find(entry => entry.manifest.name === descriptor.manifest.name)! });
  const host = await memoryHost(entries);
  await host.harness.close(context);
  const harness = await Harness.open(host.storage, { settings: { progress: { persistWithinMs: 0 } }, models: host.models, registry: settings.registry.reader }, context);
  try {
    gates.hold = true;
    const replacement = settings.registry.replace(installed('optional', 10, { version: '2.0.0' }), harness);
    await started;
    await writeFile(path, JSON.stringify(config(profile, entries)));
    const rejection = assert.rejects(settings.reloadDefaultProfile(), /Missing/);
    release();
    await replacement;
    await rejection;
    assert.deepEqual(settings.defaultProfile, ['aimo-core', 'auxiliary']);
    assert.equal(settings.registry.installed.find(entry => entry.manifest.name === 'optional')?.manifest.version, '2.0.0');
  } finally { release(); await harness.close(context); }
}));
