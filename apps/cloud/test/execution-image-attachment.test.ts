// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { EmbeddedPi, loadBundle, bundleRef, type PiSession } from '../src/pi.js';
import { id, digest, now } from '../src/store.js';
import { executionResult } from './support/round2.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import type { ArtifactRef } from '@aimo/contracts';

/**
 * An inspection's own image must arrive in the turn that asked for it, and the read receipt must
 * follow actual delivery: an image too large to deliver is not evidence that anyone looked.
 */
test('a captured image rides back with its execution, and an undeliverable one leaves the obligation open', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-execution-image-'));
  const provider = 'execution-image'; const model = 'scripted';
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const target = { kind: 'host_selector' as const, deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: id() };
  const surface: ExecutionToolSurface = { target, preference: 'auto', discovery: {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, displayName: 'Document', availability: 'Ready', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest([]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  } };
  const code: ArtifactRef = { artifactId: id(), version: 1 };
  const preview: ArtifactRef = { artifactId: id(), version: 1 };
  const reads: { callId: string; ref: ArtifactRef }[] = [];
  let oversized = false; let readAttempts = 0; let turn = 0; let failure: unknown; let session: PiSession | undefined;
  const results: AssistantMessage[] = [];
  const reply = (content: AssistantMessage['content'], stopReason: 'toolUse' | 'stop' = 'toolUse') => {
    const message: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider, model, stopReason, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const call = (name: string, args: unknown) => reply([{ type: 'toolCall', id: id(), name, arguments: args as Record<string, unknown> }]);
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: model, name: model, reasoning: false, input: ['text', 'image'], cost: zeroCost, contextWindow: 131072, maxTokens: 4096, api: 'openai-completions', provider, baseUrl: 'http://127.0.0.1:1' }],
      streamSimple: (_model, context) => {
        try {
          const last = context.messages.filter(message => message.role === 'toolResult').at(-1);
          if (last) results.push(last as unknown as AssistantMessage);
          switch (++turn) {
            case 1: return call('aimo_discover', { codeLane: 'CSharpCode' });
            case 2: return call('aimo_execute', { operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: code }, inputBindings: [] });
            case 3: oversized = true; return call('aimo_execute', { operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: code }, inputBindings: [] });
            default: return reply([{ type: 'text', text: 'Done.' }], 'stop');
          }
        } catch (error) { failure = error; return reply([{ type: 'text', text: 'Fixture failed.' }], 'stop'); }
      } });
    await runtime.setRuntimeApiKey(provider, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ modelRuntime: runtime, provider, model }).open({ workingDirectory: directory, transcriptPath: join(directory, 'session.jsonl'), bundle, callbacks: {
      toolSurface: async () => surface, discover: async () => ({ observations: [surface.discovery], selectedTarget: target }),
      createCode: async () => code,
      readArtifact: async ref => {
        readAttempts++;
        assert.deepEqual(ref, preview, 'only the execution\'s own produced artifact is offered for attachment');
        if (oversized) throw new Error('artifact_context_limit');
        return { mediaType: 'image/png', image: { data: 'aGVsbG8=', mimeType: 'image/png' } };
      },
      // The execution produces one preview of its own.
      execute: async () => ({ ...executionResult(id()), snapshot: { ...executionResult(id()).snapshot, artifactRefs: [preview] } }),
      artifactRead: (callId, ref) => { reads.push({ callId, ref }); },
      complete: async () => {}, requestInput: async () => [], delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Inspect the model.', { conversationId: id(), runId: id(), agentId: id(), frozenInput: { intent: 'Inspect the model.', boardId: id(), expectedBoardRevision: 0, selectionRefs: [], annotations: [] }, skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [code, preview] });
    if (failure) throw failure;

    const executions = results.filter(message => (message as unknown as { toolName?: string }).toolName === 'aimo_execute');
    assert.equal(executions.length, 2, 'both executions returned a tool result');
    const [delivered, withheld] = executions as unknown as { content: { type: string; mimeType?: string }[] }[];
    assert.ok(delivered!.content.some(part => part.type === 'image' && part.mimeType === 'image/png'), 'the capture rides back in its own tool result');
    assert.ok(delivered!.content.some(part => part.type === 'text'), 'the execution report is still the text part');
    assert.ok(!withheld!.content.some(part => part.type === 'image'), 'an undeliverable image is not fabricated into the result');
    assert.equal(readAttempts, 2, 'attachment was attempted for both executions');
    assert.equal(reads.length, 1, 'only the delivered image produced a read receipt');
    assert.deepEqual(reads[0]!.ref, preview);
  } finally { session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
