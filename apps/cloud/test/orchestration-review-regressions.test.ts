// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { OperationCapability, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle, type PiSession } from '../src/pi.js';
import { executionToolSelection, type ExecutionToolSurface } from '../src/execution-tools.js';
import { recordDiagnostic, type PiDiagnostic, type RunMetrics } from '../src/workflow-metrics.js';
import { digest, id, now } from '../src/store.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

test('oversized automatic utility schemas preserve explicitly selected code but explicit oversized operations remain refused', () => {
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const operation: OperationCapability = { name: 'query_objects', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', fileParameterPointers: [], description: 'Large optional utility', parameterSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 1000 }, (_, index) => ['field' + index, { type: 'string', description: 'A'.repeat(150) }])), additionalProperties: false } };
  const surface: ExecutionToolSurface = { target, targetRef: id(), preference: 'auto', discovery: { targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'One document', observation: { state: 'available', observedAt: now() } }] }, capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest('large-query'), routerStatus: 'Ready', hostStatus: 'Ready', operations: [operation], codeLanes: ['CSharpCode'], supportsHostContinuation: false } } };
  const automatic = executionToolSelection(surface, [], { codeLane: 'CSharpCode' });
  assert.equal(automatic.reason, 'ready');
  assert.deepEqual(automatic.codeLanes, ['CSharpCode']);
  assert.ok(automatic.parameters);
  assert.ok(Buffer.byteLength(JSON.stringify(automatic.parameters)) <= 131072);
  assert.equal(automatic.operations.some(value => value.name === 'query_objects'), false);
  const explicit = executionToolSelection(surface, ['query_objects'], { codeLane: 'CSharpCode' });
  assert.equal(explicit.reason, 'selection_too_large');
  assert.equal(explicit.parameters, undefined, 'an explicitly requested oversized operation cannot disappear silently');
});

test('real SDK distinguishes admitted worker/todo failures from pre-admission SDK rejection', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-tool-attribution-'));
  let session: PiSession | undefined, turn = 0, workerCalls = 0, todoCalls = 0;
  const observations: PiDiagnostic[] = [], metrics: RunMetrics = { modelTurns: 0, invalidToolCalls: 0 };
  const reply = (content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'tool-attribution', model: 'fixture', content, stopReason, timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const call = (name: string, args: Record<string, unknown>) => reply([{ type: 'toolCall', id: 'call-' + turn, name, arguments: args }], 'toolUse');
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider('tool-attribution', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'Tool attribution', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }], streamSimple: () => {
      switch (++turn) {
        case 1: return call('aimo_delegate', { mode: 'fail' });
        case 2: return call('todo', { action: 'list' });
        case 3: return call('aimo_delegate', { mode: 4 });
        default: return reply([{ type: 'text', text: 'Attribution checked.' }]);
      }
    } });
    await runtime.setRuntimeApiKey('tool-attribution', 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: 'tool-attribution', model: 'fixture', modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle, callbacks: {
      workerTools: async () => [{ name: 'aimo_delegate', label: 'delegate', description: 'Reject unavailable fixture model', parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['fail'] } }, required: ['mode'], additionalProperties: false }, execute: async () => { workerCalls++; return { content: [{ type: 'text', text: 'worker_model_unavailable' }], details: { aimoErrorCode: 'worker_model_unavailable', aimoErrorCategory: 'capability' } }; } } as ToolDefinition],
      todo: async () => { todoCalls++; return { content: [{ type: 'text', text: 'Fixture todo rejection' }], details: { tasks: [], nextId: 1, error: 'Fixture rejected' }, isError: true }; },
      diagnostic: event => { observations.push(event); recordDiagnostic(metrics, event); },
      discover: async () => ({}), execute: async () => ({}), createCode: async () => ({ artifactId: id(), version: 1 }), requestInput: async () => [], complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Inspect diagnostic attribution.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Inspect attribution.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.equal(turn, 4); assert.equal(workerCalls, 1); assert.equal(todoCalls, 1);
    const tools = observations.filter((event): event is Extract<PiDiagnostic, { kind: 'tool' }> => event.kind === 'tool');
    assert.deepEqual(tools.map(event => [event.toolCallId, event.name, event.source, event.isError]), [['call-1', 'aimo_delegate', 'cloud', true], ['call-2', 'todo', 'cloud', true], ['call-3', 'aimo_delegate', 'sdk', true]]);
    assert.equal(metrics.tools!.aimo_delegate!.sdkRejections, 1);
    assert.equal(metrics.tools!.todo!.sdkRejections, 0);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
