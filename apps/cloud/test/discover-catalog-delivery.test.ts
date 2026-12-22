// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, Context } from '@earendil-works/pi-ai';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle } from '../src/pi.js';
import type { PiSession } from '../src/pi.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import { digest, id, now } from '../src/store.js';

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const providerId = 'aimo-catalog-delivery';
const modelId = 'capture';
function response(content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop', input = 0) {
  const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider: providerId, model: modelId, timestamp: Date.now(), usage: { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input, cost: { ...zeroCost, total: 0 } } };
  const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason, message }); return stream;
}
const call = (name: string, arguments_: Record<string, unknown>) => response([{ type: 'toolCall', id: id(), name, arguments: arguments_ }], 'toolUse');
const lastResult = (context: Context, name: string) => {
  const message = context.messages.filter(message => message.role === 'toolResult' && message.toolName === name).at(-1);
  assert.ok(message && message.role === 'toolResult', 'missing ' + name + ' result');
  return { isError: message.isError, value: JSON.parse((message.content[0] as { text: string }).text) };
};

test('D8 a repeated discovery points at the catalog already in context; fullCatalog, a failed call and a compaction resend it', { timeout: 30_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-catalog-delivery-'));
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id() };
  // Large enough that the compaction below has earlier turns to summarize.
  const operations = Array.from({ length: 160 }, (_, index) => ({ name: 'gh_operation_' + index, version: '1.0.0', source: 'host' as const, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const,
    fileParameterPointers: [], description: 'Observed operation ' + index + ' ' + 'x'.repeat(600), parameterSchema: { type: 'object', properties: { Value: { type: 'number' } } } }));
  const discovery: DiscoveryResult = {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Cluster.gh', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest('catalog-one'), routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['GhCode'], supportsHostContinuation: false },
  };
  const surface: ExecutionToolSurface = { target, targetRef: 'ref-one', preference: 'auto', discovery };
  let session: PiSession | undefined; let checkError: unknown; let turn = 0; let failNext = false; let summaries = 0;
  const catalogOf = (context: Context) => lastResult(context, 'aimo_discover').value.discovery.observations[0].capabilities;
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Catalog delivery', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }],
      streamSimple: (_model, context) => {
        if (/context summarization assistant/.test(getCurrentSystemPrompt(context.messages) ?? '')) { summaries++; return response([{ type: 'text', text: '## Goal\nSummarized earlier discovery.' }]); }
        try {
          switch (++turn) {
            case 1: return call('aimo_discover', { targetRef: 'ref-one' });
            case 2:
              assert.equal(catalogOf(context).operations.length, 160, 'the first result carries the catalog');
              assert.equal(catalogOf(context).catalogUnchanged, undefined);
              return call('aimo_discover', { targetRef: 'ref-one', operationNames: ['gh_operation_1'] });
            case 3: {
              const result = lastResult(context, 'aimo_discover').value;
              assert.equal(result.discovery.observations[0].capabilities.operations, undefined, 'an unchanged catalog is not resent');
              assert.equal(result.discovery.observations[0].capabilities.catalogUnchanged.catalogHash, digest('catalog-one'));
              assert.ok(result.discovery.observations[0].targets.targets.length, 'targets are always returned');
              assert.deepEqual(result.executionSelection.operations.map((operation: { name: string }) => operation.name), ['gh_operation_1']);
              assert.ok(result.executionSchema, 'the exact schema is still delivered');
              return call('aimo_discover', { targetRef: 'ref-one', fullCatalog: true });
            }
            case 4:
              assert.equal(catalogOf(context).operations.length, 160, 'fullCatalog forces the list');
              failNext = true;
              return call('aimo_inspect_target', { targetRef: 'ref-two' });
            case 5:
              assert.equal(lastResult(context, 'aimo_inspect_target').isError, true);
              return call('aimo_inspect_target', { targetRef: 'ref-one' });
            case 6:
              assert.equal(lastResult(context, 'aimo_inspect_target').value.observations[0].capabilities.catalogUnchanged?.catalogHash, digest('catalog-one'), 'inspection shares the ledger');
              // Reported usage over the threshold: Pi compacts after this turn.
              return response([{ type: 'text', text: 'Checked.' }], 'stop', 125_000);
            case 7:
              return call('aimo_discover', { targetRef: 'ref-one' });
            case 8:
              assert.equal(catalogOf(context).operations.length, 160, 'after a compaction the catalog is sent in full again');
              return response([{ type: 'text', text: 'Done.' }]);
            default: throw new Error('Unexpected model turn');
          }
        } catch (error) { checkError ??= error; return response([{ type: 'text', text: 'Fixture assertion failed.' }]); }
      },
    });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({
      transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle,
      callbacks: {
        toolSurface: async () => structuredClone(surface),
        discover: async (targetRef?: string) => {
          if (failNext) { failNext = false; throw new Error('target_not_observed'); }
          return { devices: [], observations: [discovery], targetReferences: [{ targetRef }], selectedTarget: target, targetDiscovery: { targetRef, ...discovery } };
        },
        workingSet: async () => ({ revision: 0, entries: [] }),
        execute: async () => ({}), createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      } as never,
    });
    const context = { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Inspect the GH document.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } };
    await session.prompt('Inspect the GH document.', context);
    assert.ifError(checkError); assert.equal(turn, 6);
    // Pi may summarize the history and a split turn prefix separately; wait until the compaction has settled.
    for (let wait = 0, seen = -1; wait < 100 && (summaries === 0 || seen !== summaries); wait++) { seen = summaries; await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.ok(summaries >= 1, 'the threshold compaction ran');
    await session.continue('Continue.');
    for (let wait = 0; wait < 200 && turn < 8; wait++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ifError(checkError); assert.equal(turn, 8);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
