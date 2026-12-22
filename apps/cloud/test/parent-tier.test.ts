// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { Message, TargetAddress } from '@aimo/contracts';
import { consultParentTier, parseParentTierAnswer, strongWithoutGate, type ParentTierPort } from '../src/decisions/parent-tier.js';
import { credentialHash } from '../src/auth.js';
import { AiMoSessionService } from '../src/sessions.js';
import type { RunRecord } from '../src/records.js';
import { EmbeddedPi, bundleRef, loadBundle, preflightContent, PREFLIGHT_MAX_CHARS, projectTranscript, type PiFactory, type PiOpenOptions, type PiSession } from '../src/pi.js';
import { id, now } from '../src/store.js';
import type { SessionRunContext } from '@aimo/contracts';

const answer = (text: string): ParentTierPort => async () => ({ text, model: 'fixture/luna' });

test('parent_tier keeps the strong parent unless a confident answer says the whole request is simple', async () => {
  assert.equal(strongWithoutGate({ intent: '继续', attachments: 0, continuation: true }), 'continuation');
  assert.equal(strongWithoutGate({ intent: '看看这张图', attachments: 1, continuation: false }), 'attachments');
  assert.equal(strongWithoutGate({ intent: 'x'.repeat(201), attachments: 0, continuation: false }), 'long_request');
  assert.equal(strongWithoutGate({ intent: 'Rhino 连上了吗', attachments: 0, continuation: false }), undefined);
  assert.deepEqual(parseParentTierAnswer('```json\n{"tier":"fast","confidence":0.9,"reason":"status check"}\n```'), { tier: 'fast', confidence: 0.9, reason: 'status check' });
  assert.equal(parseParentTierAnswer('{"tier":"medium"}'), undefined);
  const simple = { intent: 'Rhino 连上了吗', attachments: 0, continuation: false };
  const fast = await consultParentTier(answer('{"tier":"fast","confidence":0.92,"reason":"status check"}'), simple);
  assert.equal(fast.tier, 'fast'); assert.equal(fast.fallback, false);
  assert.equal((await consultParentTier(answer('{"tier":"fast","confidence":0.6}'), simple)).reason, 'fallback:low_confidence');
  assert.equal((await consultParentTier(answer('not json'), simple)).reason, 'fallback:invalid_answer');
  assert.equal((await consultParentTier(undefined, simple)).reason, 'fallback:gate_unavailable');
  const late: ParentTierPort = (_input, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve(undefined)));
  const keepAlive = setInterval(() => {}, 1000); // the gate's timer is unref'd, as in production
  const timedOut = await consultParentTier(late, simple, { timeoutMs: 20, threshold: 0.8 }).finally(() => clearInterval(keepAlive));
  assert.equal(timedOut.tier, 'strong'); assert.equal(timedOut.reason, 'fallback:timeout');
  let asked = false;
  const continued = await consultParentTier(async () => { asked = true; return { text: '{"tier":"fast","confidence":1}' }; }, { ...simple, continuation: true });
  assert.equal(continued.tier, 'strong'); assert.equal(asked, false, 'a rule decision never asks the model');
});

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
test('a fast parent opens on the fast model with preflight state and escalates before any generation-scale effect', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-parent-tier-'));
  const models: string[] = [], preflights: string[] = [], created: string[] = [], escalations: string[] = [];
  let session: PiSession | undefined, turn = 0, error: unknown, discoveries = 0;
  const reply = (model: string, content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'tier-test', model, content, stopReason, timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    const model = (modelId: string) => ({ id: modelId, name: modelId, reasoning: true, input: ['text'] as ('text' | 'image')[], cost, contextWindow: 131072, maxTokens: 2048 });
    runtime.registerProvider('tier-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [model('strong'), model('fast')], streamSimple: (selected, context) => {
      try {
        models.push(selected.id);
        // Custom messages reach the model as ordinary context text.
        const text = JSON.stringify(context.messages);
        if (!preflights.length && text.includes('observedAt') && text.includes('workingSet')) preflights.push(text);
        const call = (name: string, args: Record<string, unknown>) => reply(selected.id, [{ type: 'toolCall', id: 'call-' + turn, name, arguments: args }], 'toolUse');
        switch (++turn) {
          case 1: return reply(selected.id, [
            { type: 'toolCall', id: 'call-1a', name: 'aimo_create_code', arguments: { name: 'a.cs', content: 'return 1;', orchestration: { mode: 'direct', reason: 'Single program.' } } },
            { type: 'toolCall', id: 'call-1b', name: 'aimo_create_code', arguments: { name: 'b.cs', content: 'return 2;', orchestration: { mode: 'direct', reason: 'Same fast turn.' } } }], 'toolUse');
          case 2: return call('aimo_create_code', { name: 'a.cs', content: 'return 1;', orchestration: { mode: 'direct', reason: 'Single program.' } });
          case 3: return reply(selected.id, [{ type: 'text', text: 'Done.' }]);
          default: throw new Error('Unexpected repeated model turn');
        }
      } catch (caught) { error = caught; return reply(selected.id, [{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey('tier-test', 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: 'tier-test', model: 'strong', modelRuntime: runtime, thinkingLevel: 'high' }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle,
      preflight: true, fastTier: { provider: 'tier-test', model: 'fast', thinkingLevel: 'medium', escalated: name => { escalations.push(name); } },
      callbacks: {
        discover: async () => { discoveries++; return { devices: [], observations: [] }; },
        workingSet: async () => ({ revision: 0, entries: [] }),
        createCode: async name => { created.push(name); return { artifactId: id(), version: 1 }; },
        execute: async () => { throw new Error('No execution in this fixture.'); },
        requestInput: async () => { throw new Error('No user question.'); }, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      } });
    await session.prompt('Write the program.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Write.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(error);
    assert.deepEqual(models, ['fast', 'strong', 'strong'], 'the refused call is repeated by the strong model');
    assert.deepEqual(created, ['a.cs'], 'neither call of the fast turn created anything; only the strong repeat did');
    assert.deepEqual(escalations, ['aimo_create_code']);
    assert.equal(discoveries, 1); assert.equal(preflights.length, 1);
    assert.match(preflights[0]!, /workingSet.{0,8}entries/);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

class StoppingPi implements PiFactory {
  continued = 0;
  constructor(readonly answer: string) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    const say = (runId: string) => {
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'message', id: id(), timestamp: now(), message: { role: 'assistant', content: [{ type: 'text', text: this.answer }], api: 'fixture', provider: 'fixture', model: 'fixture', stopReason: 'stop', timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } }) + '\n');
      options.callbacks.diagnostic?.({ kind: 'model', durationMs: 1, inputTokens: 1, outputTokens: 1, stopReason: 'stop' } as never);
      void runId;
    };
    return { prompt: async (text: string, context: SessionRunContext) => {
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } }) + '\n');
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }) + '\n');
      say(context.runId);
    }, continue: async () => { this.continued++; await options.callbacks.complete('Continued and completed.', []); },
    abort: async () => {}, dispose() {} } as PiSession;
  }
}

test('a stop with no Ready host document is blocked; a Ready document still requires host delivery', { timeout: 30_000 }, async () => {
  for (const withDocument of [false, true]) {
    const directory = mkdtempSync(join(tmpdir(), 'aimo-host-stop-')); const pi = new StoppingPi('当前没有打开的 Rhino 文档，请打开 Rhino 后再继续。');
    const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1',
      accounts: [{ principalId: 'stop-owner', accountName: 'stop-owner', displayName: 'Stop owner', credentialHash: credentialHash('test-only') }], piFactory: pi });
    try {
      const login = service.auth.login('stop-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
      const project = service.createProject(actor, 'Host stop');
      {
        const pairing = service.devices.pairing('stop-owner', 'Studio');
        const device = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'studio', connectorInstanceId: id(), connectorVersion: 'test' });
        const record = service.store.require<{ device: { connectionState: string } }>('device', device.deviceId); record.device.connectionState = 'online'; service.store.put('device', device.deviceId, record);
        const target: TargetAddress = { kind: 'host_selector', deviceId: device.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
        service.store.put('discovery', device.deviceId, { targets: { deviceId: device.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: withDocument ? 'Ready' : 'Unavailable', displayName: 'Massing', observation: { state: 'available', observedAt: now() } }] },
          capabilities: { deviceId: device.deviceId, catalogHash: 'sha256:x', observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false } });
      }
      const conversation = service.createConversation(actor, project.projectId, { title: 'stop' });
      const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: '新建Rhino文件' /* E7: document creation is an inferred delivery obligation; generic edit wording alone is not. */, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
      for (let i = 0; i < 200 && service.getRun(actor, receipt.runId).run.phase !== 'terminal'; i++) await new Promise(resolve => setTimeout(resolve, 25));
      const run = service.store.require<RunRecord>('run', receipt.runId);
      assert.equal(run.run.outcome, withDocument ? 'failed' : 'blocked', JSON.stringify(run.run.error));
      if (withDocument) { assert.equal(pi.continued, 1, 'a Ready document keeps the usual continuation'); assert.equal(run.completion, undefined); }
      else { assert.equal(pi.continued, 0, 'no automatic continuation on a missing host'); assert.equal(run.completion, undefined); assert.equal(run.run.blockers?.[0].blockedBy, 'host'); }
    } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
  }
});

test('a failed switch to the strong model keeps refusing generation-scale calls (fail closed)', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-parent-tier-fail-'));
  const models: string[] = [], created: string[] = [], escalations: string[] = [], errors: string[] = [];
  let session: PiSession | undefined, turn = 0, error: unknown;
  const reply = (provider: string, model: string, content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider, model, content, stopReason, timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    const model = (modelId: string) => ({ id: modelId, name: modelId, reasoning: true, input: ['text'] as ('text' | 'image')[], cost, contextWindow: 131072, maxTokens: 2048 });
    const stream = (provider: string) => (selected: { id: string }, context: { messages: unknown[] }) => {
      try {
        models.push(selected.id);
        if (turn === 0) void runtime.removeRuntimeApiKey('tier-strong');
        const last = context.messages.at(-1) as { role?: string; content?: { text?: string }[] } | undefined;
        if (last?.role === 'toolResult') errors.push(String(last.content?.[0]?.text ?? ''));
        switch (++turn) {
          case 1: case 2: return reply(provider, selected.id, [{ type: 'toolCall', id: 'call-' + turn, name: 'aimo_create_code', arguments: { name: 'a.cs', content: 'return 1;', orchestration: { mode: 'direct', reason: 'Single program.' } } }], 'toolUse');
          case 3: return reply(provider, selected.id, [{ type: 'text', text: 'Reported the unavailable model.' }]);
          default: throw new Error('Unexpected repeated model turn');
        }
      } catch (caught) { error = caught; return reply(provider, selected.id, [{ type: 'text', text: 'Fixture assertion failed.' }]); }
    };
    // The strong model's credential disappears once the run has started, so selecting it fails.
    runtime.registerProvider('tier-fast', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [model('fast')], streamSimple: stream('tier-fast') as never });
    runtime.registerProvider('tier-strong', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', models: [model('strong')], streamSimple: stream('tier-strong') as never });
    await runtime.setRuntimeApiKey('tier-fast', 'test-only'); await runtime.setRuntimeApiKey('tier-strong', 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: 'tier-strong', model: 'strong', modelRuntime: runtime, thinkingLevel: 'high' }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle,
      fastTier: { provider: 'tier-fast', model: 'fast', thinkingLevel: 'medium', escalated: name => { escalations.push(name); } },
      callbacks: { discover: async () => ({}), createCode: async name => { created.push(name); return { artifactId: id(), version: 1 }; },
        execute: async () => { throw new Error('No execution.'); }, requestInput: async () => { throw new Error('No user question.'); }, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {} } });
    await session.prompt('Write the program.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Write.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(error);
    assert.deepEqual(models, ['fast', 'fast', 'fast']);
    assert.deepEqual(created, [], 'nothing generation-scale ran on the fast model');
    assert.deepEqual(escalations, []);
    assert.equal(errors.filter(text => text.includes('parent_escalation_failed')).length, 2);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('the preflight message is bounded and lists only open visual obligations', () => {
  const obligation = (state: string, index: number) => ({ obligationId: id(), title: 'View ' + index, state, criteria: Array.from({ length: 16 }, () => 'c'.repeat(500)), reviews: Array.from({ length: 16 }, () => ({ observation: 'o'.repeat(4000) })) });
  const visual = [...Array.from({ length: 10 }, (_, i) => obligation('passed', i)), obligation('pending', 99), obligation('revise', 98)];
  const entries = Array.from({ length: 200 }, (_, i) => ({ entryId: 'e' + i, role: 'reference', label: 'l'.repeat(1000), artifactRef: { artifactId: id(), version: 1 } }));
  const content = preflightContent(now(), { devices: [{ deviceId: id(), displayName: 'windows-test-host', connectionState: 'online' }] }, { revision: 3, routingMode: 'auto', entries }, visual);
  assert.ok(content.length <= PREFLIGHT_MAX_CHARS, `preflight is ${content.length} characters`);
  const parsed = JSON.parse(content);
  assert.deepEqual(parsed.visualObligations.map((item: { title: string }) => item.title), ['View 99', 'View 98']);
  assert.equal(JSON.stringify(parsed.visualObligations).includes('ooo'), false, 'review bodies stay behind aimo_visual_review list');
  assert.match(String(parsed.workingSet), /omitted \(too large\): call aimo_working_set/);
  assert.equal(parsed.discovery.devices[0].displayName, 'windows-test-host');
});

test('a cancellation during the parent_tier consultation is not overwritten', { timeout: 30_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-tier-cancel-')); const pi = new StoppingPi('unused');
  let release!: () => void; const consulted = new Promise<void>(resolve => { release = resolve; }); let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  const gate: ParentTierPort = async () => { entered(); await consulted; return { text: '{"tier":"strong","confidence":1,"reason":"test"}' }; };
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', parentTierGate: gate,
    accounts: [{ principalId: 'cancel-owner', accountName: 'cancel-owner', displayName: 'Cancel owner', credentialHash: credentialHash('test-only') }], piFactory: pi });
  try {
    const login = service.auth.login('cancel-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Cancel'), conversation = service.createConversation(actor, project.projectId, { title: 'cancel' });
    const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Rhino 连上了吗', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    await started;
    service.cancel(actor, receipt.runId, id());
    release();
    for (let i = 0; i < 200 && service.getRun(actor, receipt.runId).run.phase !== 'terminal'; i++) await new Promise(resolve => setTimeout(resolve, 25));
    const run = service.store.require<RunRecord>('run', receipt.runId);
    assert.equal(run.run.cancelSummary.requested, true, 'the cancellation survives the gate write');
    assert.equal(run.run.outcome, 'cancelled');
    assert.equal(run.parentTier?.tier, 'strong');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('preflight marks truncated lists and fast-tier sandbox writes escalate while read-only listings do not', { timeout: 20_000 }, async () => {
  const open = Array.from({ length: 17 }, (_, i) => ({ obligationId: id(), title: 'V' + i, state: 'blocked' }));
  const parsed = JSON.parse(preflightContent(now(), { devices: [] }, { revision: 0, routingMode: 'auto', entries: Array.from({ length: 40 }, (_, i) => ({ entryId: 'e' + i, role: 'reference' })) }, open));
  assert.equal(parsed.visualObligations.at(-1), '1 more: call aimo_visual_review list');
  assert.equal(parsed.workingSet.entries.at(-1), '8 more: call aimo_working_set');
  assert.equal(JSON.parse(preflightContent(now(), undefined, undefined, undefined)).visualObligations, 'unavailable: call aimo_visual_review list');

  const directory = mkdtempSync(join(tmpdir(), 'aimo-parent-tier-ws-'));
  const models: string[] = [], ran: string[] = [], escalations: string[] = [];
  let session: PiSession | undefined, turn = 0, error: unknown;
  const reply = (model: string, content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'tier-ws', model, content, stopReason, timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const sandboxTool = (name: string) => ({ name, label: name, description: name, parameters: { type: 'object', properties: { command: { type: 'string' }, path: { type: 'string' }, content: { type: 'string' } }, additionalProperties: true },
    execute: async (_id: string, args: Record<string, unknown>) => { ran.push(name + ':' + String(args.command ?? args.path)); return { content: [{ type: 'text' as const, text: 'ok' }], details: {} }; } });
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    const model = (modelId: string) => ({ id: modelId, name: modelId, reasoning: true, input: ['text'] as ('text' | 'image')[], cost, contextWindow: 131072, maxTokens: 2048 });
    runtime.registerProvider('tier-ws', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [model('strong'), model('fast')], streamSimple: selected => {
      try {
        models.push(selected.id);
        const calls = (entries: [string, Record<string, unknown>][]) => reply(selected.id, entries.map(([name, args], index) => ({ type: 'toolCall' as const, id: `call-${turn}-${index}`, name, arguments: args })), 'toolUse');
        switch (++turn) {
          case 1: return calls([['bash', { command: 'ls openspec' }], ['bash', { command: 'find . -name x -delete' }], ['write', { path: 'a.cs', content: 'x' }]]);
          case 2: return calls([['write', { path: 'a.cs', content: 'x' }]]);
          case 3: return reply(selected.id, [{ type: 'text', text: 'Done.' }]);
          default: throw new Error('Unexpected repeated model turn');
        }
      } catch (caught) { error = caught; return reply(selected.id, [{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey('tier-ws', 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: 'tier-ws', model: 'strong', modelRuntime: runtime, thinkingLevel: 'high' }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle,
      workspace: { cwd: directory, tools: ['bash', 'write'].map(sandboxTool) as never, skills: [], guidance: '' },
      fastTier: { provider: 'tier-ws', model: 'fast', thinkingLevel: 'medium', escalated: name => { escalations.push(name); } },
      callbacks: { discover: async () => ({}), createCode: async () => ({ artifactId: id(), version: 1 }), execute: async () => { throw new Error('No execution.'); },
        requestInput: async () => { throw new Error('No user question.'); }, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {} } });
    await session.prompt('Look around.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Look.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(error);
    assert.deepEqual(models, ['fast', 'strong', 'strong']);
    assert.equal(escalations.length, 1);
    assert.deepEqual(ran.filter(entry => entry.startsWith('write') || entry.includes('-delete')), ['write:a.cs'], 'only the strong repeat wrote; the fast turn wrote and deleted nothing');
    assert.ok(ran.includes('bash:ls openspec'), 'a read-only listing runs on the fast tier'); assert.deepEqual(escalations, ['bash'], 'the deleting find escalates');
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('the preflight names an authorized new-document creation', () => {
  const parsed = JSON.parse(preflightContent(now(), { devices: [] }, { revision: 0, routingMode: 'auto', entries: [] }, [], [{ kind: 'Rhino', operation: 'new_document', targetRef: 'ref-1', note: 'Creation only.' }]));
  assert.deepEqual(parsed.newDocuments, [{ kind: 'Rhino', note: 'Creation only.', operation: 'new_document', targetRef: 'ref-1' }]);
  assert.equal(JSON.parse(preflightContent(now(), { devices: [] }, undefined, [], [])).newDocuments, undefined);
});

test('a late parent_tier answer is observed after the strong fallback, never used', async () => {
  const keepAlive = setInterval(() => {}, 1000);
  const lates: { outcome: string; latencyMs: number }[] = [];
  const observed = new Promise<void>(resolve => {
    void consultParentTier(async () => { await new Promise(done => setTimeout(done, 60)); return { text: '{"tier":"fast","confidence":1}' }; },
      { intent: 'Rhino 连上了吗', attachments: 0, continuation: false }, { timeoutMs: 20, threshold: 0.8 }, late => { lates.push(late); resolve(); })
      .then(decision => { assert.equal(decision.tier, 'strong'); assert.equal(decision.reason, 'fallback:timeout'); });
  });
  await observed; clearInterval(keepAlive);
  assert.equal(lates.length, 1); assert.equal(lates[0]!.outcome, 'answered'); assert.ok(lates[0]!.latencyMs >= 50);
});
