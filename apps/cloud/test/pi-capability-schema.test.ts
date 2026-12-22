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
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, Context } from '@earendil-works/pi-ai';
import type { DiscoveryResult, OperationCapability, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle } from '../src/pi.js';
import type { PiSession } from '../src/pi.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import { digest, id, now } from '../src/store.js';

const registeredNames = ['aimo_complete', 'aimo_create_code', 'aimo_discover', 'aimo_execute', 'aimo_read_artifact', 'aimo_read_skill', 'aimo_request_input'];
/** D6: exact schemas arrive as aimo_discover result data; the tool definitions never change. */
const lastResult = (context: Context, name: string) => {
  const message = context.messages.filter(message => message.role === 'toolResult' && message.toolName === name).at(-1);
  assert.ok(message && message.role === 'toolResult', 'missing ' + name + ' result');
  return { isError: message.isError, value: JSON.parse((message.content[0] as { text: string }).text) };
};
const discoveredSchema = (context: Context) => lastResult(context, 'aimo_discover').value.executionSchema as { targetRef: string | null; lanes: string[]; aimo_execute: Record<string, unknown> } | undefined;
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const providerId = 'aimo-capability-schema';
const modelId = 'capture';

function response(content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider: providerId, model: modelId, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
  const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason, message }); return stream;
}
const call = (name: string, arguments_: Record<string, unknown>) => response([{ type: 'toolCall', id: id(), name, arguments: arguments_ }], 'toolUse');
const operation = (name: string, version: string, parameter: string, source: 'host' | 'router' = 'host'): OperationCapability => ({ name, version, source, targetKind: source === 'host' ? 'Rhino' : 'Any', scope: source === 'host' ? 'RhinoDocument' : 'Host', parameterSchema: { type: 'object', properties: { [parameter]: { type: 'number' } }, required: [parameter], additionalProperties: false }, fileParameterPointers: [], description: name });

test('H3 real SDK delivers narrowed exact schemas through discovery, refuses stale versions, and invalidates a replaced instance', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-capability-'));
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const observation = (version: string, parameter: string, observedTarget = target): DiscoveryResult => ({
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target: observedTarget, availability: 'Ready', displayName: 'Explicit document', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'partial', catalogHash: digest([version, parameter]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [operation('wall', version, parameter), operation('window', '1.0.0', 'Size'), operation('wall', version, 'RouterOnly', 'router')], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  });
  let surface: ExecutionToolSurface = { target: null, preference: 'auto' };
  let session: PiSession | undefined; let checkError: unknown; let turn = 0; let firstTools: Context['tools'];
  const executed: unknown[] = []; const contexts: Context[] = [];
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Capture real SDK tools', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }],
      streamSimple: (_model, context) => {
        contexts.push(JSON.parse(JSON.stringify(context)) as Context);
        try {
          const names = getCurrentTools(context.messages)?.map(tool => tool.name).sort();
          firstTools ??= getCurrentTools(context.messages); assert.deepEqual(getCurrentTools(context.messages), firstTools, 'tool definitions stay identical for the session');
          const schema = turn >= 2 ? discoveredSchema(context) : undefined;
          const validate = schema ? ajv.compile(schema.aimo_execute) : undefined;
          const args = (version: string, parameters: Record<string, number>, name = 'wall') => ({ operationOrCode: { kind: 'operation', name, version, parameters }, inputBindings: [] });
          switch (++turn) {
            case 1:
              assert.deepEqual(names, registeredNames);
              return call('aimo_request_input', { questions: [{ questionId: 'target', prompt: 'Choose a document.', kind: 'target', required: true, targets: [target] }] });
            case 2:
              assert.deepEqual(names, registeredNames, 'observing a large catalog does not change any tool definition');
              return call('aimo_discover', { operationNames: ['wall'] });
            case 3:
              assert.ok(validate); assert.equal(validate(args('1.0.0', { Length: 2 })), true);
              assert.equal(validate(args('1.0.0', { RouterOnly: 2 })), false, 'same-name Router entry must not shadow the selected host');
              assert.equal(validate(args('1.0.0', { Size: 2 }, 'window')), false, 'unselected operation is absent from this task schema');
              assert.equal(validate({ operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: id(), version: 1 } }, inputBindings: [] }), false, 'automatic mode must not promote code ahead of the selected domain operation');
              return call('aimo_execute', args('1.0.0', { Length: 2 }));
            case 4:
              assert.equal(executed.length, 1);
              // The catalog changed after execution; the model still holds the 1.0.0 schema.
              return call('aimo_execute', args('1.0.0', { Length: 2 }));
            case 5: {
              assert.equal(executed.length, 1, 'the stale exact schema is refused before the domain callback');
              const refused = lastResult(context, 'aimo_execute'); assert.equal(refused.isError, true);
              assert.equal(refused.value.error.code, 'execution_schema_mismatch'); assert.equal(refused.value.error.changedSinceDiscovery, true); assert.equal(refused.value.error.dispatched, false);
              assert.ok(refused.value.error.issues.length > 0);
              return call('aimo_discover', { operationNames: ['wall'] });
            }
            case 6:
              assert.ok(validate); assert.equal(validate(args('2.0.0', { Width: 3 })), true);
              assert.equal(validate(args('1.0.0', { Length: 2 })), false, 'old exact version and parameter schema were invalidated');
              return call('aimo_execute', args('2.0.0', { Width: 3 }));
            case 7:
              assert.equal(executed.length, 2);
              return call('aimo_execute', args('2.0.0', { Width: 3 }));
            case 8:
              assert.equal(executed.length, 2, 'replacement instance cannot inherit the earlier target schema');
              assert.equal(lastResult(context, 'aimo_execute').value.error.code, 'target_reference_conflict');
              return call('aimo_discover', { operationNames: ['wall'] });
            case 9:
              assert.equal(discoveredSchema(context), undefined, 'no exact schema for a target that is no longer observed');
              return response([{ type: 'text', text: 'The target changed; no automatic replacement was selected.' }]);
            default: throw new Error('Unexpected model turn');
          }
        } catch (error) { checkError = error; return response([{ type: 'text', text: 'Fixture assertion failed.' }]); }
      },
    });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({
      transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle,
      callbacks: {
        toolSurface: async () => structuredClone(surface),
        discover: async () => ({ devices: [], observations: surface.discovery ? [surface.discovery] : [], selectedTarget: surface.target }),
        requestInput: async () => { surface = { target, preference: 'auto', discovery: observation('1.0.0', 'Length') }; return [{ questionId: 'target', kind: 'target', target }]; },
        execute: async (_toolId, domain) => {
          executed.push(domain);
          surface = { ...surface, discovery: executed.length === 1 ? observation('2.0.0', 'Width') : observation('3.0.0', 'Height', { ...target, hostInstanceId: id() }) };
          return { checked: true };
        },
        createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      },
    });
    await session.prompt('Use the selected document and current wall operation.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Check target-specific operations.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(checkError); assert.equal(turn, 9); assert.equal(executed.length, 2);
    assert.deepEqual(surface.target, target, 'the accepted selector remains unchanged');
    const discoveryMessage = contexts[2]!.messages.filter(message => message.role === 'toolResult').at(-1)!;
    assert.doesNotMatch(JSON.stringify(discoveryMessage), /parameterSchema|resultSchema/, 'catalog summaries must not duplicate all parameter schemas in model context');
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('H3 real SDK honors an explicit C# tool selection while the UI preference remains automatic', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-explicit-code-'));
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const codeRef = { artifactId: id(), version: 1 };
  const surface: ExecutionToolSurface = { target, preference: 'auto', discovery: {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Selected document', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest('code-selection'), routerStatus: 'Ready', hostStatus: 'Ready', operations: [operation('wall', '1.0.0', 'Width')], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  } };
  let session: PiSession | undefined; let checkError: unknown; let turn = 0; let executed = 0;
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Explicit code capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      try {
        switch (++turn) {
          case 1:
            assert.deepEqual(getCurrentTools(context.messages)?.map(tool => tool.name).sort(), registeredNames);
            return call('aimo_discover', { codeLane: 'CSharpCode' });
          case 2: {
            const schema = discoveredSchema(context); assert.ok(schema); assert.deepEqual(schema.lanes, ['CSharpCode']);
            const validate = ajv.compile(schema.aimo_execute);
            const code = { operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: codeRef }, inputBindings: [] };
            assert.equal(validate(code), true);
            assert.equal(validate({ operationOrCode: { kind: 'operation', name: 'wall', version: '1.0.0', parameters: { Width: 3 } }, inputBindings: [] }), false);
            return call('aimo_execute', code);
          }
          case 3: assert.equal(executed, 1); return response([{ type: 'text', text: 'The explicitly selected C# path was retained.' }]);
          default: throw new Error('Unexpected model turn');
        }
      } catch (error) { checkError = error; return response([{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle, callbacks: {
      toolSurface: async () => surface, discover: async () => ({ observations: [surface.discovery], selectedTarget: target }),
      execute: async (_toolId, call) => { assert.equal(call.kind, 'code'); executed++; return { checked: true }; },
      requestInput: async () => [], createCode: async () => codeRef, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Please use C# for this task even though a wall operation exists.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [codeRef], selectedTarget: target, frozenInput: { clientRequestId: id(), intent: 'Please use C#.', preference: 'auto', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [codeRef], selectionRefs: [], annotations: [] } });
    assert.ifError(checkError); assert.equal(turn, 3); assert.equal(executed, 1);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('H3 real SDK refreshes a newly loaded host plugin instead of retaining its earlier unknown catalog', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-plugin-refresh-'));
  const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const surface: ExecutionToolSurface = { target, preference: 'auto', discovery: {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Same instance', observation: { state: 'unknown', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'unknown', catalogHash: digest('before-load'), routerStatus: 'Ready', hostStatus: 'Unknown', operations: [], codeLanes: [], supportsHostContinuation: false },
  } };
  let session: PiSession | undefined; let checkError: unknown; let turn = 0; let executed = 0;
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Plugin load capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      try {
        switch (++turn) {
          case 1: assert.deepEqual(getCurrentTools(context.messages)?.map(tool => tool.name).sort(), registeredNames); return call('aimo_discover', { operationNames: ['wall'] });
          case 2: {
            const schema = discoveredSchema(context); assert.ok(schema, 'the newly observed plugin must enable the selected operation');
            const args = { operationOrCode: { kind: 'operation', name: 'wall', version: '3.0.0', parameters: { Thickness: 2 } }, inputBindings: [] };
            assert.equal(ajv.compile(schema.aimo_execute)(args), true); return call('aimo_execute', args);
          }
          case 3: assert.equal(executed, 1); return response([{ type: 'text', text: 'The new plugin catalog was used.' }]);
          default: throw new Error('Unexpected model turn');
        }
      } catch (error) { checkError = error; return response([{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey(providerId, 'test-only'); const bundle = loadBundle();
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle, callbacks: {
      toolSurface: async () => structuredClone(surface),
      discover: async () => {
        Object.assign(surface.discovery!.capabilities, { completeness: 'partial', hostStatus: 'Ready', catalogHash: digest('after-load'), operations: [operation('wall', '3.0.0', 'Thickness')] });
        return { selectedTarget: target, observations: [surface.discovery] };
      },
      execute: async () => { executed++; return { checked: true }; }, requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Refresh the plugin that was loaded on the selected instance.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], selectedTarget: target, frozenInput: { clientRequestId: id(), intent: 'Use the refreshed catalog.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(checkError); assert.equal(turn, 3); assert.equal(executed, 1);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('real SDK returns a new exact schema when targetRef changes and passes the fixed reference to execution', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-target-ref-'));
  const first: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const second = { ...first, documentId: id() }; const references = [id(), id()];
  let selected = 0; let turn = 0; let checkError: unknown; let session: PiSession | undefined; let firstTools: Context['tools'];
  const executed: string[] = [];
  const observation = (): DiscoveryResult => ({ targets: { deviceId: first.deviceId, observedAt: now(), completeness: 'complete', targets: [first, second].map(target => ({ target, availability: 'Ready', displayName: 'Document', observation: { state: 'available', observedAt: now() } })) }, capabilities: { deviceId: first.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest([]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [operation('wall', '1.0.0', 'Length')], codeLanes: ['CSharpCode'], supportsHostContinuation: false } });
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Target reference capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      try {
        firstTools ??= getCurrentTools(context.messages); assert.deepEqual(getCurrentTools(context.messages), firstTools, 'switching targets never rewrites a tool definition');
        const execute = turn >= 1 ? discoveredSchema(context) : undefined;
        const args = (targetRef: string) => ({ targetRef, operationOrCode: { kind: 'operation', name: 'wall', version: '1.0.0', parameters: { Length: 2 } }, inputBindings: [] });
        switch (++turn) {
          case 1: return call('aimo_discover', { targetRef: references[0], operationNames: ['wall'] });
          case 2: {
            assert.ok(execute); const schema = execute.aimo_execute as any; assert.equal(execute.targetRef, references[0]);
            assert.equal(schema.properties.targetRef.const, references[0]); assert.ok(schema.required.includes('targetRef'));
            return call('aimo_execute', args(references[0]!));
          }
          case 3: return call('aimo_discover', { targetRef: references[1], operationNames: ['wall'] });
          case 4: {
            assert.ok(execute); assert.equal((execute.aimo_execute as any).properties.targetRef.const, references[1]);
            return call('aimo_execute', args(references[0]!));
          }
          case 5:
            assert.deepEqual(executed, [references[0]], 'stale target reference is refused before the domain callback');
            assert.equal(lastResult(context, 'aimo_execute').value.error.code, 'execution_schema_mismatch', 'the exact schema fixes targetRef');
            return call('aimo_execute', args(references[1]!));
          case 6: return response([{ type: 'text', text: 'Both documents complete.' }]);
          default: throw new Error('Unexpected turn');
        }
      } catch (error) { checkError = error; return response([{ type: 'text', text: 'Fixture stopped.' }]); }
    } });
    const bundle = loadBundle();
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    session = await new EmbeddedPi({ modelRuntime: runtime, provider: providerId, model: modelId }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks: {
      discover: async reference => { selected = references.indexOf(reference!); assert.ok(selected >= 0); return { selectedTargetRef: reference }; },
      toolSurface: async () => ({ target: selected === 0 ? first : second, targetRef: references[selected], preference: 'auto', discovery: observation() }),
      execute: async (_callId, _call, _bindings, _signal, reference) => { executed.push(reference!); return { checked: true }; },
      requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Operate on both documents.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Two documents', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(checkError); assert.equal(turn, 6); assert.deepEqual(executed, references);
  } finally { session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
