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
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { DeviceFileBinding, DeviceFileRef, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle, type PiSession } from '../src/pi.js';
import { CloudError, bytesHash, id, now } from '../src/store.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
test('real Pi SDK exposes exact device inputs, forwards bindings and reports cloud synchronization as explicit', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-device-input-')), provider = 'device-input-schema', modelId = 'capture';
  const target: TargetAddress = { kind: 'router_local', deviceId: id() };
  const fileRef: DeviceFileRef = { deviceId: target.deviceId, fileId: id(), version: 1, contentHash: bytesHash(Buffer.from('selected file bytes')), size: 19 };
  const binding: DeviceFileBinding = { slot: { kind: 'parameter', pointer: '/FilePath' }, fileRef };
  const surface: ExecutionToolSurface = { target, targetRef: 'target.bound', preference: 'auto', deviceFileRefs: [fileRef], discovery: { targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: bytesHash(Buffer.from('catalog')), routerStatus: 'Ready', hostStatus: 'NotAdvertised', supportsHostContinuation: false, codeLanes: [], operations: [{ name: 'read_local_file', version: '1.0.0', source: 'router', targetKind: 'Any', scope: 'Host', description: 'Read one registered local file.', mutability: 'read_only', fileParameterPointers: ['/FilePath'], parameterSchema: { type: 'object', properties: { FilePath: { type: 'string' } }, required: ['FilePath'], additionalProperties: false } }] } } };
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv);
  const executed: DeviceFileBinding[][] = []; let session: PiSession | undefined, checkError: unknown, turn = 0;
  const response = (content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop') => {
    const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider, model: modelId, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason, message }); return stream;
  };
  const call = (name: string, args: Record<string, unknown>) => response([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse');
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', models: [{ id: modelId, name: 'Local file schema fixture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 65536, maxTokens: 1024 }], streamSimple: (_model, context) => {
      try {
        const args = { targetRef: 'target.bound', operationOrCode: { kind: 'operation', name: 'read_local_file', version: '1.0.0', parameters: { FilePath: 'registered-input' } }, inputBindings: [], deviceFileBindings: [binding] };
        switch (++turn) {
          case 1:
            assert.match(JSON.stringify(context.messages), /selected\.gh/); assert.match(JSON.stringify(context.messages), /not cloud artifacts/);
            return call('aimo_discover', { operationNames: ['read_local_file'] });
          case 2: {
            const tool = getCurrentTools(context.messages)?.find(value => value.name === 'aimo_execute'); assert.ok(tool);
            const validate = ajv.compile(tool.parameters); assert.equal(validate(args), true, JSON.stringify(validate.errors));
            const unselected = { ...args, deviceFileBindings: [{ ...binding, fileRef: { ...fileRef, fileId: id() } }] };
            assert.equal(validate(unselected), true, 'the fixed wire schema accepts shape; the discovered exact schema checks task authority');
            return call('aimo_execute', unselected);
          }
          case 3:
            assert.deepEqual(executed, [], 'the exact execution schema rejects files outside the frozen task before the callback');
            assert.match(JSON.stringify(context.messages), /execution_schema_mismatch/);
            return call('aimo_execute', args);
          case 4:
            assert.deepEqual(executed, [[binding]]);
            return call('aimo_read_artifact', { artifactRef: { artifactId: fileRef.fileId, version: 1 } });
          case 5:
            assert.match(JSON.stringify(context.messages), /device_file_cloud_sync_required/);
            return response([{ type: 'text', text: 'The host input was read. Cloud analysis needs explicit synchronization.' }]);
          default: throw new Error('Unexpected device-input model turn');
        }
      } catch (error) { checkError = error; return response([{ type: 'text', text: 'Fixture assertion failed.' }]); }
    } });
    await runtime.setRuntimeApiKey(provider, 'fixture');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ provider, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle, callbacks: {
      toolSurface: async () => surface, discover: async () => ({ observations: [surface.discovery], selectedTarget: target }),
      execute: async (_toolId, _domain, _artifacts, _signal, _target, _repair, _output, _agentDriven, deviceFiles) => { executed.push(structuredClone(deviceFiles ?? [])); return { checked: true }; },
      readArtifact: async () => { throw new CloudError(409, 'device_file_cloud_sync_required', 'capability', 'Explicitly synchronize the source before cloud analysis.'); },
      requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
    } });
    await session.prompt('Read the local host input.', { conversationId: id(), runId: id(), agentId: id(), selectedTarget: target, skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], authorizedDeviceFileRefs: [fileRef], deviceInputMetadata: [{ fileRef, name: 'selected.gh', mediaType: 'application/octet-stream' }], frozenInput: { clientRequestId: id(), intent: 'Read the selected local host input.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: target, inputDeviceFileRefs: [fileRef], deviceInputLeaseId: id() } });
    assert.ifError(checkError); assert.equal(turn, 5); assert.deepEqual(executed, [[binding]]);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
