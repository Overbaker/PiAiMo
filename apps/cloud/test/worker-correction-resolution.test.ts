// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskRecord } from '@aimo/agent-orchestrator';
import type { Message } from '@aimo/contracts';
import { credentialHash } from '../src/auth.js';
import { AiMoSessionService } from '../src/sessions.js';
import type { RunRecord } from '../src/records.js';
import { workerScope } from '../src/subagents/bridge.js';
import { indexWorkerTask } from '../src/subagents/policy-projection.js';
import { linkTask, type WorkPackage } from '../src/subagents/work-packages.js';
import { digest, id, now } from '../src/store.js';
import { projectTranscript } from '../src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession, SessionRunContext } from '../src/pi.js';

class PlantingPi implements PiFactory {
  constructor(readonly work: (callbacks: PiCallbacks, context: SessionRunContext) => Promise<void>) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    return { prompt: async (text, context) => {
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } }) + '\n');
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }) + '\n');
      await this.work(options.callbacks, context);
    }, abort: async () => {}, dispose() {} };
  }
}

function plant(record: RunRecord, instruction: string, inputRefs: { artifactId: string; version: number }[], acceptance: TaskRecord['acceptance']): TaskRecord {
  return { id: id(), batchId: id(), submissionKey: id(), payloadHash: digest({ instruction }), scope: workerScope(record), input: { instruction, inputRefs, dependency: 'required' },
    requestedModel: 'fast', resolvedModel: { provider: 'correction-worker', id: 'fast' }, modelPolicyRevision: 'correction-v1', modelVerification: 'unverified',
    state: 'succeeded', revision: 4, acceptance, queuedAt: 1, startedAt: 2, modelRequestStartedAt: 3, finishedAt: 4,
    usage: { input: 5, output: 3, cacheRead: 0, cacheWrite: 0, cost: null }, result: { text: instruction + ' result' }, reservedTokens: 100, priceIncomplete: true, steering: [] };
}

test('an accepted correction resolves the baseline it corrected; an unaccepted one leaves it pending', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-correction-')); let service!: AiMoSessionService; const outcomes: string[] = [];
  const pi = new PlantingPi(async (callbacks, context) => {
    const record = service.store.require<RunRecord>('run', context.runId), store = service.store;
    const accepted = record.run.frozenInput.intent.includes('accepted');
    const baselineRef = { artifactId: id(), version: 1 };
    const baseline = plant(record, 'baseline program', [], 'rejected');
    const correction = plant(record, 'Correction: baseline program', [baselineRef], accepted ? 'accepted' : 'pending');
    const pkg: WorkPackage = { runId: record.run.runId, workPackageId: id(), model: { provider: 'correction-worker', id: 'fast' }, tier: 'fast', routedBy: 'parent', resolution: 'tier', lineage: [], taskIds: [], createdAt: now(), reroutes: [] };
    store.transaction(() => {
      for (const task of [baseline, correction]) { store.put('worker_task', task.id, task); indexWorkerTask(store, task); linkTask(store, pkg, task); }
      store.put('worker_candidates', baseline.id, [baselineRef]);
    });
    const pending = service.workers!.pendingRequired(record).map(task => task.id).sort();
    outcomes.push(accepted ? JSON.stringify(pending) : JSON.stringify(pending) + '|' + JSON.stringify([baseline.id, correction.id].sort()));
    if (accepted) await callbacks.complete('The correction replaced the baseline.', []);
    else { await assert.rejects(callbacks.complete('Still pending.', []), (error: { error?: { code?: string } }) => error?.error?.code === 'worker_required_pending'); await callbacks.complete('Reported incomplete.', []).catch(() => {}); }
  });
  service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1',
    accounts: [{ principalId: 'correction-owner', accountName: 'correction-owner', displayName: 'Correction owner', credentialHash: credentialHash('test-only') }], piFactory: pi,
    workers: { policy: { allowed: [{ provider: 'correction-worker', id: 'fast' }], serviceFastModel: { provider: 'correction-worker', id: 'fast' }, revision: 'correction-v1' } },
  });
  try {
    const login = service.auth.login('correction-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Correction resolution');
    const conversation = service.createConversation(actor, project.projectId, { title: 'accepted correction' });
    const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'accepted correction', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    for (let i = 0; i < 200 && service.getRun(actor, receipt.runId).run.phase !== 'terminal'; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
    assert.equal(outcomes[0], '[]', 'the rejected baseline is resolved by the accepted correction');
    const other = service.createConversation(actor, project.projectId, { title: 'pending correction' });
    const second = service.submit(actor, other.conversationId, { clientRequestId: id(), intent: 'pending correction', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    for (let i = 0; i < 200 && service.getRun(actor, second.runId).run.phase !== 'terminal'; i++) await new Promise(resolve => setTimeout(resolve, 50));
    const [pending, both] = outcomes[1]!.split('|');
    assert.equal(pending, both, 'both required results stay pending while the correction is undecided');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
