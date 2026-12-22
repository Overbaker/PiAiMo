// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, Context, Model } from '@earendil-works/pi-ai';
import { stream as responsesStream } from '@earendil-works/pi-ai/api/openai-responses';
import { EmbeddedPi, bundleRef, loadBundle, projectTranscript, startContinuationBranch } from '../src/pi.js';
import type { PiContinuationBranch, PiSession } from '../src/pi.js';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { requestFingerprinter } from '../src/request-fingerprint.js';
import { estimateTokens } from '../src/continuation-evidence.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { id } from '../src/store.js';

/**
 * 3.12 / 3.12a: a continuation run starts a new context branch holding only its frozen projection. Every request of the
 * run keeps what was already sent byte-identical, including when facts change mid-run; the earlier transcript stays.
 * Histories are synthetic; the Pi SDK session, transcript and openai-responses converter are the installed ones.
 */
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const responsesModel = { id: 'responses-fixture', name: 'Responses fixture', api: 'openai-responses', provider: 'openai', baseUrl: 'http://127.0.0.1:1', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 1_000_000, maxTokens: 1024, compat: { supportsAdditionalTools: true } } as unknown as Model<'openai-responses'>;
async function responsesInput(context: Context): Promise<{ input: unknown[]; tools: unknown; instructions?: unknown }> {
  let captured: { input: unknown[]; tools: unknown } | undefined;
  const events = responsesStream(responsesModel, normalizeContext(context), { apiKey: 'test-only', onPayload: payload => { captured = structuredClone(payload) as typeof captured; throw new Error('payload captured'); } });
  for await (const _event of events) { /* drain to the captured-payload error */ }
  assert.ok(captured); return captured;
}
function reply(provider: string, content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider, model: 'capture', timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...zeroCost, total: 0 } } };
  const events = createAssistantMessageEventStream(); events.push({ type: 'start', partial: message }); events.push({ type: 'done', reason, message }); return events;
}
function prng(seed: number): () => number {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
/** Pi hands custom context messages to the provider as user text. */
const text = (message: Context['messages'][number]): string => typeof message.content === 'string' ? message.content : message.content.map(part => part.type === 'text' ? part.text : part.type === 'toolCall' ? JSON.stringify(part.arguments) : '').join('');
const matching = (context: Context, predicate: (value: string) => boolean) => context.messages.filter(message => predicate(text(message)));

/** Each request of one run keeps every earlier-sent input item byte-identical under identical tools and instructions. */
async function assertFrozen(contexts: Context[]) {
  const fingerprint = requestFingerprinter(); const payloads: Awaited<ReturnType<typeof responsesInput>>[] = [];
  for (const context of contexts) {
    const payload = await responsesInput(context), observed = fingerprint(payload), previous = payloads.at(-1);
    assert.equal(observed.firstChangedIndex, undefined, 'no earlier-sent item changed'); assert.equal(observed.headerChanged, false);
    if (previous) { assert.deepEqual(payload.tools, previous.tools); assert.ok(payload.input.length > previous.input.length); }
    payloads.push(payload);
  }
  return payloads;
}

test('property: continuation projection frozen across fact changes in tool loops, re-opens and continuations; updates delivered once', { timeout: 120_000 }, async () => {
  for (let seed = 1; seed <= 8; seed++) {
    const random = prng(seed), directory = mkdtempSync(join(tmpdir(), 'aimo-frozen-projection-')), provider = 'frozen-' + seed, runId = id();
    const transcriptPath = join(directory, 'session.jsonl'); const contexts: Context[][] = []; let turns = 0, updates = 0, toolRounds = 0;
    const sessions: PiSession[] = [];
    // Fact changes land in an outbox; only an id found in a durable transcript entry is acknowledged.
    const pending = new Map<string, string>(), acknowledged = new Set<string>(), created: string[] = [];
    const change = () => { const value = 'FACT_UPDATE_' + ++updates; pending.set('u' + updates, value); created.push(value); };
    try {
      const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
      runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'capture', name: 'capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 1_000_000, maxTokens: 1024 }], streamSimple: (_model, context) => {
        contexts.at(-1)!.push(JSON.parse(JSON.stringify(context)) as Context); turns++;
        if (contexts.length > 1 && random() < 0.6) change();
        // Tool rounds inside one agent loop: the next request follows a tool result, not a prompt/continue.
        if (contexts.length > 1 && random() < 0.5 && toolRounds++ < 12) return reply(provider, [{ type: 'toolCall', id: id(), name: 'aimo_read_history', arguments: { runId: 'earlier' } }], 'toolUse');
        return reply(provider, [{ type: 'text', text: 'turn ' + turns + ' ' + 'x'.repeat(Math.floor(random() * 2000)) }]);
      } });
      await runtime.setRuntimeApiKey(provider, 'test-only');
      const bundle = loadBundle(), pi = new EmbeddedPi({ provider, model: 'capture', modelRuntime: runtime });
      const base = { discover: async () => ({}), execute: async () => ({}), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {} };
      // An earlier run in the same transcript: the continuation must not load it.
      contexts.push([]);
      const earlier = await pi.open({ transcriptPath, workingDirectory: directory, bundle, callbacks: base });
      sessions.push(earlier);
      await earlier.prompt('EARLIER_RUN_REQUEST ' + 'y'.repeat(20_000), { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'earlier', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
      earlier.dispose(); sessions.pop();
      const before = readFileSync(transcriptPath, 'utf8');
      const projection = JSON.stringify({ schema: 'aimo/continuation-projection/v1', facts: Array.from({ length: 1 + Math.floor(random() * 200) }, () => ({ executionId: id(), state: 'requires_user' })) });
      const callbacks = { ...base, readHistory: async () => ({ total: 0, messages: [] }), historyResultAllowed: () => true,
        continuationUpdates: () => [...pending].filter(([key]) => !acknowledged.has(key)).map(([key, update]) => ({ id: key, update })),
        continuationAcknowledged: (ids: string[]) => { for (const key of ids) { acknowledged.add(key); pending.delete(key); } } };
      const open = async () => { const session = await new EmbeddedPi({ provider, model: 'capture', modelRuntime: runtime }).open({ transcriptPath, workingDirectory: directory, bundle, callbacks, continuation: { runId, projection } }); sessions.push(session); contexts.push([]); return session; };
      let session = await open();
      await session.prompt('继续', { conversationId: id(), runId, agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: '继续', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
      for (let step = 0; step < 3 + Math.floor(random() * 4); step++) {
        // A service restart re-opens the same run: its branch is found again and nothing is regenerated.
        if (random() < 0.3) { session.dispose(); sessions.pop(); session = await open(); }
        await session.continue!('Continue the remaining work.');
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(readFileSync(transcriptPath, 'utf8').startsWith(before), 'the earlier transcript is kept byte-identical');
      const all = contexts.slice(1).flat();
      for (const context of all) {
        assert.equal(matching(context, value => value === projection).length, 1);
        assert.equal(text(context.messages[0]!), projection, 'the projection is the first message after the system prompt and tools');
        assert.ok(!JSON.stringify(context.messages).includes('EARLIER_RUN_REQUEST'), 'the earlier branch is not loaded');
        assert.ok(getCurrentSystemPrompt(context.messages) === getCurrentSystemPrompt(contexts[0]![0]!.messages));
      }
      // Within the run (also across re-opens) every request is an append-only extension of the previous one.
      await assertFrozen(all);
      const last = JSON.stringify(all.at(-1)!.messages);
      for (const [index, value] of created.entries()) {
        const count = last.split(value).length - 1;
        if (acknowledged.has('u' + (index + 1))) assert.equal(count, 1, value + ' delivered exactly once');
        else assert.equal(count, 0, value + ' is still in the outbox, not in the context');
      }
      // A change made while tools ran reached the model before its next request, after the tool result.
      if (toolRounds) assert.ok(all.some((context, index) => index > 0 && context.messages.at(-2)?.role === 'toolResult' && /FACT_UPDATE_/.test(text(context.messages.at(-1)!))), 'an update followed a tool result within the loop');
      assert.deepEqual(projectTranscript(transcriptPath).filter(message => message.role === 'user').map(message => message.text.slice(0, 19)), ['EARLIER_RUN_REQUEST', '继续']);
    } finally { for (const session of sessions) { await session.abort(); session.dispose(); } rmSync(directory, { recursive: true, force: true }); }
  }
});

test('4: a crash between the branch marker and the projection is completed from the saved bytes without a second reset', { timeout: 30_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-branch-crash-')), transcriptPath = join(directory, 'session.jsonl'), runId = id(), projection = '{"schema":"aimo/continuation-projection/v1"}';
  try {
    const manager = SessionManager.create(directory, directory); manager.setSessionFile(transcriptPath);
    manager.appendMessage({ role: 'user', content: 'EARLIER', timestamp: 1 }); manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'ok' }], api: 'openai-completions', provider: 'p', model: 'm', stopReason: 'stop', timestamp: 2, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } } as AssistantMessage);
    // The crash: the marker of the new branch was written, its projection was not.
    manager.resetLeaf(); manager.appendCustomEntry('aimo.context_branch', { runId, fromLeafId: null });
    const reopened = SessionManager.open(transcriptPath, directory, directory);
    assert.equal(startContinuationBranch(reopened, { runId, projection }), true);
    assert.equal(startContinuationBranch(reopened, { runId, projection }), false, 'a populated branch is left alone');
    const again = SessionManager.open(transcriptPath, directory, directory);
    assert.equal(startContinuationBranch(again, { runId, projection }), false);
    const entries = readFileSync(transcriptPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(entries.filter(entry => entry.customType === 'aimo.context_branch').length, 1, 'no second reset');
    assert.equal(entries.filter(entry => entry.customType === 'aimo.continuation-evidence').length, 1);
    assert.deepEqual(again.buildSessionContext().messages.map(message => (message as { customType?: string }).customType), ['aimo.continuation-evidence']);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('1: a history result that loses authorization is omitted behind an explicit reset boundary', { timeout: 30_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-history-revoke-')), provider = 'history-revoke', transcriptPath = join(directory, 'session.jsonl');
  const contexts: Context[] = []; let turns = 0, allowed = true;
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'capture', name: 'capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      contexts.push(JSON.parse(JSON.stringify(context)) as Context);
      if (++turns === 1) return reply(provider, [{ type: 'toolCall', id: id(), name: 'aimo_read_history', arguments: { messageIds: ['m1'] } }], 'toolUse');
      if (turns === 2) { allowed = false; return reply(provider, [{ type: 'toolCall', id: id(), name: 'aimo_read_skill', arguments: { name: 'aimo-cloud' } }], 'toolUse'); }
      return reply(provider, [{ type: 'text', text: 'done' }]);
    } });
    await runtime.setRuntimeApiKey(provider, 'test-only');
    const bundle = loadBundle(); const read: string[] = [];
    const session = await new EmbeddedPi({ provider, model: 'capture', modelRuntime: runtime }).open({ transcriptPath, workingDirectory: directory, bundle, callbacks: { discover: async () => ({}), execute: async () => ({}), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      readHistory: toolCallId => { read.push(toolCallId); return { messages: [{ messageId: 'm1', role: 'assistant', text: 'SECRET_EARLIER_TEXT' }] }; }, historyResultAllowed: toolCallId => read.includes(toolCallId) && allowed } });
    await session.prompt('read history', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'read', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    session.dispose();
    assert.match(JSON.stringify(contexts[1]!.messages), /SECRET_EARLIER_TEXT/);
    assert.doesNotMatch(JSON.stringify(contexts[2]!.messages), /SECRET_EARLIER_TEXT/); assert.match(JSON.stringify(contexts[2]!.messages), /no longer authorized/);
    const resets = readFileSync(transcriptPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.customType === 'aimo.context_reset');
    assert.deepEqual(resets.map(entry => entry.data.reason), ['history_revoked'], 'one explicit reset boundary');
    assert.match(readFileSync(transcriptPath, 'utf8'), /SECRET_EARLIER_TEXT/, 'the transcript itself is unchanged');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('3.12a acceptance: a continuation after a ~200k-token run sends <=20k uncached tokens, reuses the system/tool prefix and keeps it frozen', { timeout: 60_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-continuation-projection-')), provider = 'projection-acceptance', cost = zeroCost;
  let phase: 'first' | 'continue' = 'first', turns = 0, mutate: ((index: number) => void) | undefined; let historyId: string | undefined;
  const contexts: Record<typeof phase, Context[]> = { first: [], continue: [] };
  const create = ModelRuntime.create.bind(ModelRuntime);
  t.mock.method(ModelRuntime, 'create', async (options: Parameters<typeof ModelRuntime.create>[0]) => {
    const runtime = await create(options);
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'capture', name: 'capture', reasoning: false, input: ['text'], cost, contextWindow: 1_000_000, maxTokens: 1024 }], streamSimple: (_model, context) => {
      contexts[phase].push(JSON.parse(JSON.stringify(context)) as Context); turns++;
      const big = (label: string) => label + ' ' + Array.from({ length: 9000 }, (_, i) => `room ${i} wall offsets and corridor layout notes`).join('; ');
      if (phase === 'first') return turns === 1 ? reply(provider, [{ type: 'text', text: big('FIRST_ANALYSIS') }]) : turns === 2 ? reply(provider, [{ type: 'text', text: big('FIRST_DELIVERY') }, { type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'Plan delivered', artifactRefs: [] } }], 'toolUse') : reply(provider, [{ type: 'text', text: 'Finished.' }]);
      // Continuation: a fact changes after the first request; the change arrives as an appended message only.
      if (turns === 1) { mutate!(0); return reply(provider, [{ type: 'text', text: 'Checked the earlier facts.' }]); }
      // A second fact changes while the loop runs tools: it must reach the very next request, after the tool result.
      if (turns === 2) mutate!(1);
      if (turns === 2) return reply(provider, [{ type: 'toolCall', id: id(), name: 'aimo_read_history', arguments: { messageIds: [historyId!] } }], 'toolUse');
      if (turns === 3) return reply(provider, [{ type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'Continued', artifactRefs: [] } }], 'toolUse');
      return reply(provider, [{ type: 'text', text: 'Finished.' }]);
    } }); return runtime;
  });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', pi: { provider, model: 'capture', apiKey: 'test-only' }, accounts: [{ principalId: 'u', accountName: 'u', displayName: 'u', credentialHash: credentialHash('test') }] });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
  const project = service.createProject(actor, 'test'), conversation = service.createConversation(actor, project.projectId, { title: 'MIC' });
  const submit = (intent: string) => service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const finished = async (runId: string) => { const deadline = Date.now() + 20_000; while (service.getRun(actor, runId).run.phase !== 'terminal') { assert.ok(Date.now() < deadline, 'run finishes'); await new Promise(resolve => setTimeout(resolve, 10)); } return service.getRun(actor, runId).run; };
  const first = submit('生成 MIC 住宅平面方案说明');
  const firstRun = await finished(first.runId); assert.equal(firstRun.outcome, 'succeeded', JSON.stringify(firstRun.error));
  // The earlier run left 140 failed executions of unknown effects (INCIDENT 70ae6b21 shape, multiplied).
  // Realistic shape: one device and Rhino host, three documents.
  const device = id(), host = id(), documents = [id(), id(), id()];
  const facts = Array.from({ length: 140 }, (_, index) => {
    const executionId = id(), snapshot = { executionId, routerRunId: id(), revision: 3, dispatchState: 'terminal', cancelState: 'none', outcome: 'failed', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: new Date().toISOString() }, artifactRefs: [] };
    const record = { submit: { executionId, runId: first.runId, projectId: project.projectId, conversationId: conversation.conversationId, agentId: id(), target: { kind: 'host_selector', deviceId: device, hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: documents[index % 3]! }, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: id(), version: 1 } }, inputBindings: [], deadlineUtc: new Date(0).toISOString() }, toolCallId: id(), toolDigest: id(), sent: true, cancelRequested: false, snapshot, result: { sourceEvidence: 'router_response', snapshot, report: { success: false, status: 'failed', code: 'RuntimeFailed', summary: 'Ambiguous match found for FindObject.', compilation: { phase: 'Completed', succeeded: true, diagnostics: [] }, effects: null, target: null, warnings: [] } } } as unknown as ExecutionRecord;
    service.store.put('execution', executionId, record); return record;
  });
  mutate = index => { const e = service.store.require<ExecutionRecord>('execution', facts[index]!.submit.executionId); const snapshot = { ...e.snapshot, outcome: 'succeeded' as const }; service.store.put('execution', e.submit.executionId, { ...e, snapshot, result: { ...e.result!, snapshot, report: { ...e.result!.report!, success: true, status: 'succeeded', code: '' } } }); };
  historyId = service.conversation(actor, conversation.conversationId).messages.find(message => message.role === 'assistant' && message.text.startsWith('FIRST_ANALYSIS'))!.messageId;
  const transcriptPath = service.conversationRecord(actor, conversation.conversationId).transcriptPath, before = readFileSync(transcriptPath, 'utf8');
  phase = 'continue'; turns = 0;
  const second = submit('继续');
  const run = await finished(second.runId);
  assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
  // 3.10: explicit ancestry at admission; the first run keeps its own chain.
  assert.equal(run.continuationOfRunId, first.runId); assert.equal(run.chainId, first.runId); assert.equal(run.ancestryInferred, undefined);
  assert.equal(service.getRun(actor, first.runId).run.chainId, first.runId);
  // 5: the public run carries a bounded view; the paged route returns every identity.
  assert.equal(run.continuationFactCount, 140); assert.equal(run.continuationFacts!.length, 64);
  const paged = [...service.continuationFactPage(actor, second.runId).facts, ...service.continuationFactPage(actor, second.runId, 64).facts];
  assert.deepEqual(new Set(paged.map(fact => fact.executionId)), new Set(facts.map(fact => fact.submit.executionId)));
  assert.ok(run.continuationFacts!.every(fact => fact.originRunId === first.runId && fact.state === 'requires_user'));
  // The original transcript is intact and still projected; the continuation added a branch after it.
  const after = readFileSync(transcriptPath, 'utf8'); assert.ok(after.startsWith(before));
  const branch = after.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(entry => entry.customType === 'aimo.context_branch');
  assert.equal(branch.parentId, null); assert.equal(branch.data.runId, second.runId); assert.equal(branch.data.fromLeafId, before.trim().split('\n').map(line => JSON.parse(line)).at(-1).id);
  assert.ok(service.conversation(actor, conversation.conversationId).messages.some(message => message.messageId === historyId));
  // Requests of the continuation: frozen prefix, one projection, the fact change appended once, prior messages by reference.
  const requests = contexts.continue; assert.equal(requests.length, 4);
  const payloads = await assertFrozen(requests);
  const projection = text(requests[0]!.messages[0]!), isUpdate = (value: string) => value.startsWith('{"note":"State changes');
  assert.match(projection, /"schema":"aimo\/continuation-projection\/v1"/);
  for (const context of requests) { assert.equal(text(context.messages[0]!), projection); assert.equal(matching(context, value => value === projection).length, 1); assert.ok(!JSON.stringify(context.messages).includes('FIRST_DELIVERY')); }
  assert.equal(matching(requests[0]!, isUpdate).length, 0);
  const update = matching(requests[1]!, isUpdate); assert.equal(update.length, 1); assert.equal(matching(requests[3]!, isUpdate).length, 2, 'appended once each, never repeated');
  const inLoop = requests[2]!.messages; assert.equal(inLoop.at(-2)!.role, 'toolResult'); assert.ok(isUpdate(text(inLoop.at(-1)!)), 'the in-loop change precedes the next request');
  assert.deepEqual(JSON.parse(text(inLoop.at(-1)!)).updates, [{ executionId: facts[1]!.submit.executionId, from: 'requires_user', to: 'resolved' }]);
  // Outbox: both transitions acknowledged from their transcript entries.
  const outbox = service.store.require<{ states: Record<string, string> }>('continuation_projection', second.runId).states;
  assert.equal(outbox[facts[0]!.submit.executionId], 'resolved'); assert.equal(outbox[facts[1]!.submit.executionId], 'resolved'); assert.equal(outbox[facts[2]!.submit.executionId], 'requires_user');
  assert.deepEqual(JSON.parse(text(update[0]!)).updates, [{ executionId: facts[0]!.submit.executionId, from: 'requires_user', to: 'resolved' }]);
  const readBack = requests[2]!.messages.filter(message => message.role === 'toolResult' && message.toolName === 'aimo_read_history').at(-1)!;
  assert.match(text(readBack), /FIRST_ANALYSIS/);
  const parsed = JSON.parse(projection);
  assert.equal(parsed.facts.length, 140); assert.ok(parsed.priorRuns[0].messageIds.includes(historyId) || parsed.priorRuns[0].messageIndex, 'earlier messages stay addressable');
  // Cache: system prompt and tools are those of the earlier run, so only the new input items are uncached.
  const earlier = await responsesInput(contexts.first.at(-1)!);
  assert.deepEqual(payloads[0]!.tools, earlier.tools, 'tool definitions unchanged across the continuation');
  assert.equal(JSON.stringify(payloads[0]!.instructions ?? null), JSON.stringify(earlier.instructions ?? null));
  assert.equal(getCurrentSystemPrompt(contexts.first.at(-1)!.messages), getCurrentSystemPrompt(requests[0]!.messages));
  // Measured on the complete serialized provider input, independent of the projection estimator: at a conservative
  // 2.5 bytes per token, 20k tokens are 50,000 bytes; the earlier run's request is ~226k tokens by the same rule of 4.
  const earlierBytes = Buffer.byteLength(JSON.stringify(earlier.input)), firstBytes = Buffer.byteLength(JSON.stringify(payloads[0]!.input));
  assert.ok(earlierBytes > 800_000, `synthetic earlier input ${earlierBytes} bytes`);
  assert.ok(firstBytes <= 50_000, `first continuation request input is ${firstBytes} bytes`);
  assert.ok(estimateTokens(JSON.stringify(payloads[0]!.input)) <= 20_000);
});

test('5/1: more than 1024 facts stay complete in the projection and the paged route; history reads re-authorize the initiator', { timeout: 60_000 }, async t => {
  const { ManagedPiFactory, serviceAt, newTask, actor } = await import('./support/round2.js');
  const directory = mkdtempSync(join(tmpdir(), 'aimo-many-facts-')); let branch: PiContinuationBranch | undefined;
  const factory = new ManagedPiFactory(); const open = factory.open.bind(factory);
  factory.open = async options => { if (options.continuation) branch = options.continuation; return open(options); };
  const service = serviceAt(directory, factory, true);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const { project, conversation, intent } = newTask(service);
  const finished = async (runId: string) => { const deadline = Date.now() + 20_000; while (service.getRun(actor, runId).run.phase !== 'terminal') { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10)); } };
  const first = service.submit(actor, conversation.conversationId, intent); await finished(first.runId);
  const device = id(), host = id(), ids: string[] = [];
  for (let index = 0; index < 1100; index++) {
    const executionId = id(); ids.push(executionId);
    const snapshot = { executionId, dispatchState: 'terminal', cancelState: 'none', outcome: 'failed', resultCompleteness: 'complete', artifactRefs: [] };
    service.store.put('execution', executionId, { submit: { executionId, runId: first.runId, projectId: project.projectId, conversationId: conversation.conversationId, target: { kind: 'host_selector', deviceId: device, hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: device }, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: id(), version: 1 } }, deadlineUtc: new Date(0).toISOString() }, toolCallId: id(), sent: true, cancelRequested: false, snapshot, result: { sourceEvidence: 'router_response', snapshot, report: { success: false, status: 'failed', code: 'RuntimeFailed', summary: '', compilation: { phase: 'Completed', succeeded: true, diagnostics: [] }, effects: null, target: null, warnings: [] } } } as unknown as ExecutionRecord);
  }
  const second = service.submit(actor, conversation.conversationId, { ...intent, clientRequestId: id(), intent: '继续' }); await finished(second.runId);
  const run = service.getRun(actor, second.runId).run;
  assert.equal(run.continuationFactCount, 1100); assert.equal(run.continuationFacts!.length, 64);
  const pages: string[] = []; let offset: number | undefined = 0;
  while (offset !== undefined) { const page = service.continuationFactPage(actor, second.runId, offset); assert.ok(page.facts.length <= 256); pages.push(...page.facts.map(fact => fact.executionId)); offset = page.nextOffset; }
  assert.deepEqual(pages.sort(), [...ids].sort(), 'every identity through the paged route');
  const projection = JSON.parse(branch!.projection);
  assert.deepEqual(projection.facts.map((fact: { executionId: string }) => fact.executionId).sort(), [...ids].sort(), 'every identity in the model projection');
  assert.ok(projection.facts.every((fact: { target: string }) => projection.targets[fact.target] === `device:${device}/host:${host}/Rhino/RhinoDocument/document:${device}`));
  assert.throws(() => service.continuationFactPage({ ...actor, principalId: 'other' }, second.runId), /forbidden|not found|initiator|auth|access/i);
  // History: re-authorized on every read and before every later request.
  const internal = service as unknown as { readHistory(runId: string, callId: string, request: object): { total: number; messages: { messageId: string }[] }; historyResultAllowed(runId: string, callId: string): boolean };
  const index = internal.readHistory(second.runId, 'call-1', { runId: first.runId });
  assert.ok(index.total >= 1); assert.equal(internal.historyResultAllowed(second.runId, 'call-1'), true); assert.equal(internal.historyResultAllowed(second.runId, 'never-read'), false);
  service.store.delete('membership', actor.principalId + ':' + project.projectId);
  assert.throws(() => internal.readHistory(second.runId, 'call-2', { messageIds: [index.messages[0]!.messageId] }), /project/i);
  assert.equal(internal.historyResultAllowed(second.runId, 'call-1'), false, 'revoked access withdraws what was read');
});
