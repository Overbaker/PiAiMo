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
import { contextEconomy, recordDiagnostic, type RunMetrics } from '../src/workflow-metrics.js';
import { CompletionBlockedError } from '../src/workflow-errors.js';
import { executionResult } from './support/round2.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';

test('real SDK counts pre-callback rejection, reports completion blockers and avoids discovery for local tools', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-workflow-observations-'));
  const provider = 'workflow-observations'; const model = 'scripted';
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const metrics: RunMetrics = { modelTurns: 0, invalidToolCalls: 0 };
  const target = { kind: 'host_selector' as const, deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: id() };
  const surface: ExecutionToolSurface = { target, preference: 'auto', discovery: {
    targets: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, displayName: 'Document', availability: 'Ready', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId: target.deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest([]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
  } };
  const artifact = { artifactId: id(), version: 1 }; const executionId = id();
  let turn = 0; let surfaces = 0; let executed = 0; let reconciled = false; let failure: unknown; let session: PiSession | undefined;
  const reply = (content: AssistantMessage['content'], stopReason: 'toolUse' | 'stop' = 'toolUse') => {
    const m: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider, model, stopReason, timestamp: Date.now(), usage: { input: 100, output: 10, cacheRead: 20, cacheWrite: 0, totalTokens: 130, cost: { ...zeroCost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: m }); stream.push({ type: 'done', reason: stopReason, message: m }); return stream;
  };
  const call = (name: string, args: unknown) => reply([{ type: 'toolCall', id: id(), name, arguments: args as Record<string, unknown> }]);
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: model, name: model, reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      try {
        switch (++turn) {
          case 1: return call('aimo_discover', { codeLane: 'CSharpCode' });
          case 2: return call('aimo_read_skill', { name: 'aimo-cloud' });
          case 3: return call('aimo_create_code', { name: 'test.cs', content: '// fixture' });
          case 4: return call('aimo_read_artifact', { artifactRef: artifact });
          case 5:
            assert.equal(surfaces, 2, 'three local artifact/skill tools must not query capabilities');
            // The fixed generic schema still rejects a missing required field before the callback;
            // exact-schema differences are refused inside it (see pi-execution-schema.test.ts).
            return call('aimo_execute', { operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: artifact } });
          case 6:
            assert.equal(executed, 0); assert.equal(surfaces, 3, 'SDK rejection refreshes the execution surface');
            assert.equal(metrics.invalidToolCalls, 1);
            return call('aimo_execute', { operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: artifact }, inputBindings: [] });
          case 7: assert.equal(executed, 1); return call('aimo_complete', { summary: 'Try to complete.', artifactRefs: [] });
          case 8: {
            const result = context.messages.filter(m => m.role === 'toolResult').at(-1)!;
            assert.equal(result.role, 'toolResult');
            const data = JSON.parse((result.content[0] as { text: string }).text);
            assert.equal(data.error.code, 'completion_unverified'); assert.equal(data.blockers[0].executionId, executionId);
            return call('aimo_reconcile', { executionId });
          }
          case 9: return call('aimo_complete', { summary: 'Original transfer was checked.', artifactRefs: [] });
          case 10: return reply([{ type: 'text', text: 'Verified.' }], 'stop');
          default: throw new Error('Unexpected model turn');
        }
      } catch (e) { failure = e; return reply([{ type: 'text', text: 'Fixture failed.' }], 'stop'); }
    } });
    await runtime.setRuntimeApiKey(provider, 'test-only');
    const bundle = loadBundle();
    session = await new EmbeddedPi({ modelRuntime: runtime, provider, model }).open({ workingDirectory: directory, transcriptPath: join(directory, 'session.jsonl'), bundle, callbacks: {
      toolSurface: async () => { surfaces++; return surface; }, discover: async () => ({ observations: [surface.discovery], selectedTarget: target }),
      createCode: async () => artifact, readArtifact: async () => ({ mediaType: 'text/plain', text: '// fixture' }),
      execute: async () => { executed++; return executionResult(executionId); },
      complete: async () => { if (!reconciled) throw new CompletionBlockedError([{ executionId, outcome: 'succeeded', resultCompleteness: 'incomplete', code: 'artifact_upload_failed', nextAction: 'aimo_reconcile' }]); },
      reconcile: async value => { assert.equal(value, executionId); reconciled = true; return executionResult(value); },
      requestInput: async () => [], delta() {}, syncHistory() {}, modelTurn() { metrics.modelTurns++; }, diagnostic: event => { recordDiagnostic(metrics, event); throw new Error('An observer failure must not change the agent loop.'); },
    } });
    await session.prompt('Check the workflow.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], selectedTarget: target, frozenInput: { clientRequestId: id(), intent: 'Check the workflow.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.ifError(failure); assert.equal(turn, 10); assert.equal(surfaces, 4);
    assert.equal(metrics.modelTurns, 10); assert.equal(metrics.invalidToolCalls, 1);
    assert.deepEqual(metrics.errors, { sdk_rejected: 1, completion_unverified: 1 });
    assert.equal(metrics.tools!.aimo_execute.calls, 2); assert.equal(metrics.tools!.aimo_execute.sdkRejections, 1);
    assert.equal(metrics.timings!.model!.count, 10);
    assert.ok(metrics.trace!.events.some(event => event.kind === 'task_stage' && event.stage === 'prepare'));
    assert.ok(metrics.trace!.events.some(event => event.kind === 'task_stage' && event.stage === 'projection' && event.task?.evidenceRefs?.some(ref => ref.artifactId === artifact.artifactId)));
    assert.ok(metrics.trace!.events.some(event => event.kind === 'task_stage' && event.task?.methodRef?.name === 'aimo-cloud'));
    assert.ok(metrics.trace!.events.filter(event => event.kind === 'model').every(event => typeof event.task?.effort === 'string'));
    // Billed input and cache reads are kept apart; merging them into one number is what made the
    // 2026-09-14 cache failure invisible.
    assert.equal(metrics.tokens!.input, 1000); assert.equal(metrics.tokens!.cacheRead, 200);
    assert.equal(contextEconomy(metrics).inputTokens + contextEconomy(metrics).cacheReadTokens, 1200, 'the total the provider charged for is unchanged');
    assert.doesNotMatch(JSON.stringify(metrics), /fixture|arguments|thinking/);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
