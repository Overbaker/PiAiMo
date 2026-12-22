// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { learningFactory } from '../apps/cloud/src/learning/bridge.js';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';

const directory = process.argv[2]; if (!directory) throw new Error('Configured Pi directory required.');
const output = resolve(process.argv[3] ?? '.aimo-build/experience-harness-' + Date.now()); mkdirSync(output, { recursive: true });
const configured = await loadLocalPiRuntime(directory, join(output, 'model-cache'), false, ['antigravity']);
const model = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const service = new AiMoSessionService({ dataDirectory: join(output, 'cloud'), initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false,
  accounts: [{ principalId: 'verification', accountName: 'verification', displayName: 'Verification', credentialHash: credentialHash('fixture-only') }],
  pi: { provider: model.provider, model: model.id, thinkingLevel: 'off', modelRuntime: configured.runtime },
  learningFactory: learningFactory({ projects: ['*'], model, mode: 'active', directory: join(output, 'memory'), concurrency: 4 }),
  knowledge: { python: resolve('.aimo-build/knowledge-venv/bin/python'), script: resolve('services/knowledge/worker.py'), database: join(output, 'vectors.db'), model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512, cache: resolve('.aimo-build/knowledge-models') },
});
const wait = async <T>(read: () => Promise<T | undefined>, ms: number): Promise<T> => {
  const end = Date.now() + ms; while (Date.now() < end) { const value = await read().catch(() => undefined); if (value !== undefined) return value; await new Promise(r => setTimeout(r, 200)); } throw new Error('verification_timeout');
};
try {
  const login = service.auth.login('verification', 'fixture-only'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Synthetic learning harness check'), conversation = service.createConversation(actor, project.projectId, { title: 'Units' });
  const submit = (intent: string) => service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const first = submit('Text only. Remember this durable project preference: project dimensions should use millimeters. Briefly acknowledge and finish with aimo_complete using an empty artifactRefs array.');
  const original = await wait(async () => { const run = service.getRun(actor, first.runId).run; return run.phase === 'terminal' ? structuredClone(run) : undefined; }, 120000);
  const learned = await wait(async () => { const list = await service.learning!.call(actor, project.projectId, 'list', {}) as { items: { id: string; state: string; indexState: string }[] }; const ready = list.items.filter(m => m.state === 'published' && m.indexState === 'indexed'); return ready.length ? ready : undefined; }, 180000);
  const second = submit('Text only. Which unit should our project use for dimensions? Give a short answer and finish with aimo_complete using an empty artifactRefs array.');
  const next = await wait(async () => { const run = service.getRun(actor, second.runId).run; return run.phase === 'terminal' ? run : undefined; }, 120000);
  const messages = service.conversation(actor, conversation.conversationId).messages.filter(m => m.runId === second.runId && m.role === 'assistant').map(m => m.text);
  const jobs = await service.learning!.call(actor, project.projectId, 'jobs', {});
  const result = { at: new Date().toISOString(), synthetic: true, parentModel: model, first: { id: original.runId, outcome: original.outcome }, second: { id: next.runId, outcome: next.outcome }, sourceRunUnchanged: JSON.stringify(original) === JSON.stringify(service.getRun(actor, first.runId).run), runCount: service.store.all('run').length, learned, messages, jobs, passed: original.outcome === 'succeeded' && next.outcome === 'succeeded' && messages.some(m => /millimeter|毫米|\bmm\b/i.test(m)) };
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result)); if (!result.passed) process.exitCode = 1;
} catch (error) {
  writeFileSync(join(output, 'FAILURE.json'), JSON.stringify({ error: error instanceof Error ? error.message : 'failed', runs: service.store.all('run').map((r: any) => ({ id: r.run.runId, outcome: r.run.outcome, phase: r.run.phase })), outbox: service.store.all('learning_outbox') }, null, 2));
  process.stderr.write('experience harness verification failed; see FAILURE.json\n'); process.exitCode = 1;
} finally { await service.close(); }
