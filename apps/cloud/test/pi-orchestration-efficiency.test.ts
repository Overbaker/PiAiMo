// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ModelRuntime, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle, type PiSession } from '../src/pi.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import type { ParentOrchestrationDecision } from '../src/subagents/policy-projection.js';
import { digest, id, now } from '../src/store.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

test('real SDK retains one target code/capture/save bundle and strips optional orchestration metadata from domain requests', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-efficient-'));
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const targetRef = id(), codeRef = { artifactId: id(), version: 1 };
  const operations: OperationCapability[] = ['capture_viewport', 'save_document_as'].map(name => ({ name, version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: name === 'save_document_as' ? { type: 'object', properties: { Path: { type: 'string' } }, required: ['Path'], additionalProperties: false } : { type: 'object', properties: {}, additionalProperties: false }, fileParameterPointers: [], description: name }));
  const surface: ExecutionToolSurface = { target, targetRef, preference: 'auto', discovery: { targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Isolated model', observation: { state: 'available', observedAt: now() } }] }, capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest(operations), routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode'], supportsHostContinuation: false } } };
  let session: PiSession | undefined, turn = 0, error: unknown, discoveries = 0;
  const decisions: { callId: string; name: string; decision?: ParentOrchestrationDecision }[] = [];
  const executions: OperationOrCode[] = [], schemas: string[] = [], codeInputs: string[][] = [], programs: unknown[] = [], registered: string[][] = [];
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  const reply = (content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', api: 'openai-completions', provider: 'efficient-test', model: 'fixture', content, stopReason, timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const call = (name: string, args: Record<string, unknown>) => reply([{ type: 'toolCall', id: 'call-' + turn, name, arguments: args }], 'toolUse');
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider('efficient-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'Efficiency fixture', reasoning: false, input: ['text'], cost, contextWindow: 131072, maxTokens: 2048 }], streamSimple: (_model, context) => {
      try {
        assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_delegate' && tool.description.includes('fixture/fast')), 'actual SDK context contains configured worker guidance');
        assert.equal(registered.length, 1);
        const execute = getCurrentTools(context.messages)?.find(tool => tool.name === 'aimo_execute');
        if (++turn >= 4) {
          assert.ok(execute); schemas.push(JSON.stringify(execute.parameters));
          // D6: the exact bundle is delivered once by aimo_discover and enforced by the callback.
          const discovered = context.messages.filter(message => message.role === 'toolResult' && message.toolName === 'aimo_discover').at(-1);
          assert.ok(discovered && discovered.role === 'toolResult');
          const validate = ajv.compile(JSON.parse((discovered.content[0] as { text: string }).text).executionSchema.aimo_execute);
          for (const operationOrCode of [{ kind: 'code', lane: 'CSharpCode', codeArtifactRef: codeRef }, ...operations.map(operation => ({ kind: 'operation', name: operation.name, version: operation.version, parameters: operation.name === 'save_document_as' ? { Path: 'aimo-managed-output' } : {} }))]) {
            assert.equal(validate({ targetRef, operationOrCode, inputBindings: [] }), true);
            assert.equal(validate({ targetRef: 'another-target', operationOrCode, inputBindings: [] }), false);
          }
        }
        switch (turn) {
          case 1: return call('aimo_create_code', { name: 'inspect.cs', content: 'return 1;', orchestration: { mode: 'direct', reason: 'A short serial diagnostic.' } });
          case 2: return call('aimo_create_program', { title: 'Parametric output', lane: 'CSharpCode', template: 'return {{aimo:height}};', parameters: [{ name: 'height', label: 'Height', type: 'number', default: 3 }], orchestration: { mode: 'integrate', reason: 'Combine accepted independent candidates.', workerTaskIds: ['reviewed-child'] } });
          case 3: return call('aimo_discover', { targetRef, codeLane: 'CSharpCode' });
          case 4: return call('aimo_execute', { targetRef, operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: codeRef }, inputBindings: [] });
          case 5: return call('aimo_execute', { targetRef, operationOrCode: { kind: 'operation', name: 'capture_viewport', version: '1.0.0', parameters: {} }, inputBindings: [] });
          case 6: return call('aimo_execute', { targetRef, operationOrCode: { kind: 'operation', name: 'save_document_as', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } }, inputBindings: [], managedOutput: { name: 'isolated.3dm' } });
          case 7: return call('aimo_create_code', { name: 'optional.cs', content: 'return 2;' });
          case 8: return reply([{ type: 'text', text: 'Verified callback sequence.' }]);
          default: throw new Error('Unexpected repeated model turn');
        }
      } catch (caught) { error = caught; return reply([{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey('efficient-test', 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: 'efficient-test', model: 'fixture', modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle, callbacks: {
      workerTools: async () => [{ name: 'aimo_delegate', label: 'delegate', description: 'Configured default fixture/fast', parameters: { type: 'object', properties: {}, additionalProperties: false }, execute: async () => { throw new Error('No child is required for this bounded SDK fixture.'); } } as ToolDefinition],
      workerRegistered: (_runtime, names) => { registered.push(names); },
      orchestrationDecision: (callId, name, decision) => { decisions.push({ callId, name, decision }); },
      toolSurface: async () => structuredClone(surface), discover: async () => { discoveries++; return { selectedTarget: target, observations: [surface.discovery] }; },
      createCode: async (name, content) => { codeInputs.push([name, content]); return codeRef; },
      createProgram: async request => { programs.push(request); return { programRef: codeRef, templateRef: codeRef, codeArtifactRef: codeRef }; },
      execute: async (_callId, domain, _bindings, _signal, fixedRef, _repair, managedOutput) => { assert.equal(fixedRef, targetRef); if (domain.kind === 'operation' && domain.name === 'save_document_as') assert.deepEqual(managedOutput, { name: 'isolated.3dm' }); executions.push(domain); return { checked: true }; },
      requestInput: async () => { throw new Error('No extra user question is permitted.'); }, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Create and review the isolated result.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [codeRef], selectedTarget: target, frozenInput: { clientRequestId: id(), intent: 'Create and review.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [codeRef], selectionRefs: [], annotations: [] } });
    assert.ifError(error); assert.equal(turn, 8); assert.equal(discoveries, 1);
    assert.equal(new Set(schemas).size, 1, 'same exact bundle across code, capture and save');
    assert.deepEqual(executions.map(value => value.kind === 'operation' ? value.name : value.kind), ['code', 'capture_viewport', 'save_document_as']);
    assert.deepEqual(codeInputs, [['inspect.cs', 'return 1;'], ['optional.cs', 'return 2;']]);
    assert.equal(Object.hasOwn(programs[0] as object, 'orchestration'), false);
    assert.deepEqual(decisions.map(value => [value.callId, value.name, value.decision?.mode]), [['call-1', 'aimo_create_code', 'direct'], ['call-2', 'aimo_create_program', 'integrate'], ['call-7', 'aimo_create_code', undefined]]);
    assert.ok(registered[0]!.includes('aimo_delegate'));
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
