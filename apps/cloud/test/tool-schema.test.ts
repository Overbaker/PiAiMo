// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import { assertContract, getSchema } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle } from '../src/pi.js';
import type { PiSession } from '../src/pi.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';

const providerId = 'aimo-tool-schema-test';
const modelId = 'schema-provider';
const allowedTools = ['aimo_complete', 'aimo_create_code', 'aimo_discover', 'aimo_execute', 'aimo_read_artifact', 'aimo_read_skill', 'aimo_request_input'];
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const validCall = { kind: 'operation', name: 'test_operation', version: '1.0.0', parameters: { values: [null, true, 3.5, 'text', [1, { nested: [{ deep: 'preserved' }] }], { object: { nested: [false] } }] } };
const invalidCall = { ...validCall, parameters: { outer: { inner: { constructor: 'reserved' } } } };

test('H3 every actual AiMo tool has a standalone schema while recursive data keeps server validation', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-tool-schema-'));
  const originalContract = JSON.stringify(getSchema('OperationOrCode'));
  const contexts: Context[] = [];
  let executed = false;
  let session: PiSession | undefined;
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'test-auth.json'), modelsPath: null, modelsStorePath: join(directory, 'test-models.json'), allowModelNetwork: false, refreshOnCreate: false });
    const surface: ExecutionToolSurface = {
      target: { kind: 'router_local', deviceId: 'schema-device' }, preference: 'auto',
      discovery: { targets: { deviceId: 'schema-device', observedAt: new Date().toISOString(), completeness: 'complete', targets: [] }, capabilities: { deviceId: 'schema-device', observedAt: new Date().toISOString(), completeness: 'complete', catalogHash: 'sha256:' + '0'.repeat(64), routerStatus: 'Ready', hostStatus: 'NotAdvertised', operations: [{ name: validCall.name, version: validCall.version, source: 'router', targetKind: 'Any', scope: 'Host', parameterSchema: getSchema('JsonObject') as any, fileParameterPointers: [], description: 'Observed arbitrary JSON fixture.' }], codeLanes: [], supportsHostContinuation: false } },
    };
    runtime.registerProvider(providerId, {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
      models: [{ id: modelId, name: 'Tool schema fixture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }],
      streamSimple: (_model, context) => {
        contexts.push(JSON.parse(JSON.stringify(context)) as Context);
        const stopReason = contexts.length <= 2 ? 'toolUse' : 'stop';
        const content: AssistantMessage['content'] = contexts.length === 1
          ? [{ type: 'toolCall', id: 'select-operation', name: 'aimo_discover', arguments: { operationNames: [validCall.name] } }]
          : contexts.length === 2 ? [{ type: 'toolCall', id: 'invalid-domain-arguments', name: 'aimo_execute', arguments: { operationOrCode: invalidCall, inputBindings: [] } }]
            : [{ type: 'text', text: 'Contract validation stayed at the service boundary.' }];
        const message: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider: providerId, model: modelId, stopReason, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'start', partial: message });
        stream.push({ type: 'done', reason: stopReason, message });
        return stream;
      },
    });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({
      transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle,
      callbacks: { toolSurface: async () => surface, discover: async () => ({ observations: [surface.discovery] }), execute: async () => { executed = true; return {}; }, requestInput: async () => ({}), createCode: async () => ({ artifactId: 'fixture-code', version: 1 }), complete: async () => {}, delta: () => {}, syncHistory: () => {}, modelTurn: () => {} },
    });
    await session.prompt('Check the actual tool schemas.', {
      conversationId: 'conversation-one', runId: 'run-one', agentId: 'agent-one', skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [],
      frozenInput: { clientRequestId: 'request-one', intent: 'Check schemas', boardId: 'board-one', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
    });
    assert.deepEqual(getCurrentTools(contexts[0]!.messages).map(tool => tool.name).sort(), allowedTools);
    const tools = getCurrentTools(contexts[1]!.messages);
    assert.deepEqual(tools, getCurrentTools(contexts[0]!.messages), 'discovery never rewrites a registered tool definition');
    const discovered = contexts[1]!.messages.find(message => message.role === 'toolResult' && message.toolCallId === 'select-operation');
    assert.ok(discovered && discovered.role === 'toolResult');
    const executionSchema = JSON.parse((discovered.content[0] as { text: string }).text).executionSchema;
    const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
    const validators = new Map(tools.map(tool => {
      assert.doesNotMatch(JSON.stringify(tool.parameters), /"\$(?:ref|defs|id|schema)":/, `${tool.name} must not depend on a nested schema root`);
      return [tool.name, ajv.compile(tool.parameters)] as const;
    }));
    assert.doesNotMatch(JSON.stringify(executionSchema.aimo_execute), /"\$(?:ref|defs|id|schema)":/, 'the discovered schema is standalone too');
    const execute = ajv.compile(executionSchema.aimo_execute);
    assert.ok(execute({ operationOrCode: validCall, inputBindings: [] }), JSON.stringify(execute.errors));
    assertContract('OperationOrCode', validCall);
    assert.equal(execute({ operationOrCode: { ...validCall, extra: 'undeclared' }, inputBindings: [] }), false);
    assert.equal(execute({ operationOrCode: { kind: 'code', lane: 'CSharpCode' }, inputBindings: [] }), false, 'finite reference requirements survive inlining');
    assert.equal(execute({ operationOrCode: invalidCall, inputBindings: [] }), true, 'the model schema leaves deeper arbitrary JSON open');
    assert.throws(() => assertContract('OperationOrCode', invalidCall), /Reserved JSON object key/);
    assert.equal(executed, false, 'the complete contract must reject invalid domain data before its execution callback');
    const result = contexts[2]!.messages.find(message => message.role === 'toolResult' && message.toolCallId === 'invalid-domain-arguments');
    assert.ok(result && result.role === 'toolResult' && result.isError);
    assert.match(JSON.stringify(result.content), /Reserved JSON object key/);
    assert.equal(JSON.stringify(getSchema('OperationOrCode')), originalContract, 'model projection must not mutate the public contract');
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
