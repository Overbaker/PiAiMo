// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { EmbeddedPi, loadBundle, bundleRef, reconcilePiToolResults, type PiSession } from '../src/pi.js';
import { id, digest, now } from '../src/store.js';
import { executionResult, assistant } from './support/round2.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';

const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZyN0AAAAASUVORK5CYII=';

test('real Pi SDK exposes one composed call and delivers its current image with a read receipt', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-composed-'));
  const provider = 'composed-sdk', model = 'fixture'; const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const target = { kind: 'host_selector' as const, deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: id() };
  const surface: ExecutionToolSurface = { target, preference: 'auto', discovery: {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, displayName: 'Bounded target', availability: 'Ready', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest([]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  } };
  const codeRef = { artifactId: id(), version: 1 }, imageRef = { artifactId: id(), version: 1 };
  const result = executionResult(id()); result.snapshot.artifactRefs = [imageRef];
  const receipts: unknown[] = []; let turn = 0, composedCalls = 0, imageReads = 0, failure: unknown; let session: PiSession | undefined;
  const reply = (content: AssistantMessage['content'], stopReason: 'toolUse' | 'stop' = 'toolUse') => {
    const message: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider, model, stopReason, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...zero, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const call = (name: string, args: Record<string, unknown>, callId = id()) => reply([{ type: 'toolCall', id: callId, name, arguments: args }]);
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: model, name: model, reasoning: false, input: ['text', 'image'], cost: zero, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      try {
        switch (++turn) {
          case 1: return call('aimo_discover', { codeLane: 'CSharpCode' });
          case 2:
            assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_run_code'), JSON.stringify({ tools: getCurrentTools(context.messages)?.map(t=>t.name), messages: context.messages }));
            return call('aimo_run_code', { lane: 'CSharpCode', name: 'bounded.cs', content: 'Print("bounded");', inputBindings: [] }, 'composed-sdk-call');
          case 3: {
            const toolResult = context.messages.find(message => message.role === 'toolResult' && message.toolName === 'aimo_run_code');
            assert.ok(toolResult && toolResult.role === 'toolResult'); assert.equal(toolResult.isError, false);
            assert.ok(toolResult.content.some(part => part.type === 'image' && part.data === imageData && part.mimeType === 'image/png'));
            const text = toolResult.content.find(part => part.type === 'text'); assert.ok(text && text.type === 'text');
            const payload = JSON.parse(text.text); assert.deepEqual(payload.prepared.codeArtifactRef, codeRef); assert.equal(payload.snapshot.executionId, result.snapshot.executionId);
            assert.deepEqual(receipts, [{ callId: 'composed-sdk-call', ref: imageRef }]);
            return call('aimo_complete', { summary: 'Current result inspected.', artifactRefs: [] });
          }
          default: return reply([{ type: 'text', text: 'Done.' }], 'stop');
        }
      } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture failed.' }], 'stop'); }
    } });
    await runtime.setRuntimeApiKey(provider, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ modelRuntime: runtime, provider, model }).open({ workingDirectory: directory, transcriptPath: join(directory, 'session.jsonl'), bundle, callbacks: {
      toolSurface: async () => surface, discover: async () => ({ observations: [surface.discovery], selectedTarget: target }),
      createCode: async () => { throw new Error('Separate preparation must not be called.'); }, execute: async () => { throw new Error('Separate execution must not be called.'); },
      runCode: async (callId, request) => { composedCalls++; assert.equal(callId, 'composed-sdk-call'); assert.equal(request.content, 'Print("bounded");'); return { ...result, prepared: { codeArtifactRef: codeRef } }; },
      readArtifact: async ref => { imageReads++; assert.deepEqual(ref, imageRef); return { mediaType: 'image/png', image: { data: imageData, mimeType: 'image/png' } }; },
      artifactRead: (callId, ref) => { receipts.push({ callId, ref }); },
      complete: async () => {}, reconcile: async () => result, requestInput: async () => [], delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Run one bounded candidate.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], selectedTarget: target, frozenInput: { clientRequestId: id(), intent: 'Run one bounded candidate.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(failure); assert.equal(composedCalls, 1); assert.equal(imageReads, 1);
  } finally { session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('composed recovery uses the original tool name and retains prepared references without duplication', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-composed-recovery-'));
  try {
    const manager = SessionManager.create(directory); const runId = id(); const callId = id();
    manager.appendCustomEntry('aimo.run', { runId });
    manager.appendMessage(assistant([{ type: 'toolCall', id: callId, name: 'aimo_run_code', arguments: {} }]));
    const result = { ...executionResult(id()), prepared: { codeArtifactRef: { artifactId: id(), version: 1 } } };
    assert.equal(reconcilePiToolResults(manager, [{ runId, toolCallId: callId, toolName: 'aimo_run_code', result }]).length, 1);
    assert.equal(reconcilePiToolResults(manager, [{ runId, toolCallId: callId, toolName: 'aimo_run_code', result }]).length, 0);
    const entry = manager.getEntries().find(entry => entry.type === 'message' && entry.message.role === 'toolResult');
    assert.ok(entry && entry.type === 'message' && entry.message.role === 'toolResult');
    assert.equal(entry.message.toolName, 'aimo_run_code'); assert.match(JSON.stringify(entry.message.content), /prepared/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
