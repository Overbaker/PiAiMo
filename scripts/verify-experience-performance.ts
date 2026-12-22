// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { learningFactory } from '../apps/cloud/src/learning/bridge.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';
import { fixture, scope, event } from '../packages/experience-memory/test/fixture.js';

const output = resolve(process.argv[2] ?? '.aimo-build/experience-performance'); mkdirSync(output, { recursive: true });
const f = fixture(); const ingest: number[] = [];
try { for (let i = 1; i <= 200; i++) { const start = performance.now(); await f.memory.ingest(event(f.s, i)); ingest.push(performance.now() - start); } } finally { await f.close(); }
const directory = mkdtempSync(join(tmpdir(), 'experience-perf-'));
const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
let backgroundCalls = 0;
runtime.registerProvider('performance', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', models: ['foreground', 'background'].map(id => ({ id, name: id, reasoning: false, input: ['text' as const], contextWindow: 32768, maxTokens: 2048, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } })),
  streamSimple: (model, context) => {
    const stream = createAssistantMessageEventStream();
    const background = model.id === 'background'; if (background) backgroundCalls++;
    const done = background || context.messages.at(-1)?.role === 'toolResult';
    const content = done ? [{ type: 'text' as const, text: background ? '{"candidates":[]}' : 'Done.' }] : [{ type: 'toolCall' as const, id: id(), name: 'aimo_complete', arguments: { summary: 'Text response delivered.', artifactRefs: [] } }];
    const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider: model.provider, model: model.id, stopReason: done ? 'stop' as const : 'toolUse' as const, timestamp: Date.now(), usage: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } } };
    setTimeout(() => { stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message }); }, 100);
    return stream;
  } });
await runtime.setRuntimeApiKey('performance', 'fixture');
const results: Record<string, number[]> = {};
try {
  for (const mode of ['baseline', 'learning']) {
    const service = new AiMoSessionService({ dataDirectory: join(directory, mode), initialize: true, publicUrl: 'http://localhost', taskProgress: false, accounts: [{ principalId: 'bench', accountName: 'bench', displayName: 'Bench', credentialHash: credentialHash('fixture') }], pi: { modelRuntime: runtime, provider: 'performance', model: 'foreground' }, ...(mode === 'learning' ? { learningFactory: learningFactory({ projects: ['*'], model: { provider: 'performance', id: 'background' }, mode: 'active', concurrency: 4 }) } : {}) });
    const values: number[] = [];
    try {
      const actor = { kind: 'user' as const, principalId: 'bench', sessionId: '', csrfToken: '' }, project = service.createProject(actor, mode);
      for (let i = 0; i < 30; i++) {
        const conversation = service.createConversation(actor, project.projectId, { title: 'Trial ' + i });
        const start = performance.now(), run = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Respond with a text-only greeting.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
        const end = Date.now() + 10000;
        while (service.getRun(actor, run.runId).run.phase !== 'terminal' && Date.now() < end) await new Promise(r => setTimeout(r, 5));
        if (service.getRun(actor, run.runId).run.outcome !== 'succeeded') throw new Error('foreground_failed');
        if (i >= 5) values.push(performance.now() - start);
      }
    } finally { await service.close(); }
    results[mode] = values;
  }
} finally { rmSync(directory, { recursive: true, force: true }); }
const percentile = (values: number[], p: number) => [...values].sort((a, b) => a-b)[Math.ceil(values.length*p)-1]!;
const baseline = percentile(results.baseline!, 0.95), learning = percentile(results.learning!, 0.95), ingestP95 = percentile(ingest, 0.95);
const report = { controlledFixture: true, providerDelayMs: 100, warmupRuns: 5, measuredRunsPerMode: 25, backgroundCalls, ingestP95, foregroundP95: { baseline, learning }, delta: learning / baseline - 1, passed: ingestP95 < 50 && learning / baseline < 1.1 && backgroundCalls > 0 };
writeFileSync(join(output, 'RESULTS.json'), JSON.stringify({ ...report, samples: results }, null, 2)); console.log(JSON.stringify(report)); if (!report.passed) process.exitCode = 1;
