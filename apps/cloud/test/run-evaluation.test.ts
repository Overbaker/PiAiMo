// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 3.5 (software part): the evaluation reads existing run diagnostics only and reports
// first effective tool latency, model turns, invalid calls and success per skill bundle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message, RunIntent } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { projectTranscript } from '../src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../src/pi.js';
import { distribution, evaluateRuns, readRecordedRuns, recordedRun } from '../src/run-evaluation.js';
import type { RecordedRun } from '../src/run-evaluation.js';
import { main } from '../src/evaluate-runs.js';
import { id, now } from '../src/store.js';

const run = (values: Partial<RecordedRun>): RecordedRun => ({ runId: id(), conversationId: 'c', scenario: 'massing', bundle: 'sha256:old', phase: 'terminal', outcome: 'succeeded', modelTurns: 4, invalidToolCalls: 0, firstEffectiveToolMs: 1000, ...values });

test('evaluation aggregates the four measures per bundle and compares paired scenarios only', () => {
  const runs = [
    run({ scenario: 'massing', firstEffectiveToolMs: 9000, modelTurns: 9, invalidToolCalls: 2 }),
    run({ scenario: 'plan', outcome: 'failed', firstEffectiveToolMs: null, modelTurns: 12, invalidToolCalls: 1 }),
    run({ scenario: 'only-old', firstEffectiveToolMs: 100 }),
    run({ bundle: 'sha256:new', scenario: 'massing', firstEffectiveToolMs: 3000, modelTurns: 5 }),
    run({ bundle: 'sha256:new', scenario: 'plan', firstEffectiveToolMs: 4000, modelTurns: 6 }),
    run({ bundle: 'sha256:new', scenario: 'plan', phase: 'running', outcome: null, firstEffectiveToolMs: null, modelTurns: 2 }),
  ];
  const evaluation = evaluateRuns(runs, { baseline: 'sha256:old', candidate: 'sha256:new' });
  assert.equal(evaluation.noProgressPolicy, 'observe-only');
  const [candidate, baseline] = evaluation.groups;
  assert.equal(baseline!.bundle, 'sha256:old'); assert.equal(baseline!.successRate, 2 / 3); assert.equal(baseline!.withoutEffectiveTool, 1);
  assert.deepEqual(baseline!.invalidToolCalls, { total: 3, perRun: 1 });
  assert.deepEqual(baseline!.noProgressObserved, [runs[1]!.runId], 'Observed, not refused.');
  assert.equal(candidate!.terminal, 2); assert.equal(candidate!.successRate, 1, 'An unfinished run is not counted as a failure.');
  assert.deepEqual(evaluation.comparison!.scenarios, ['massing', 'plan']);
  assert.equal(evaluation.comparison!.delta.successRate, 1 - 0.5);
  assert.equal(evaluation.comparison!.delta.medianFirstEffectiveToolMs, 3500 - 9000);
  assert.deepEqual(distribution([5, 1, 3, 2, 4]), { count: 5, min: 1, median: 3, p90: 5, max: 5, mean: 3 });
});

class RecordingPi implements PiFactory {
  constructor(readonly script: (callbacks: PiCallbacks) => Promise<void>) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    const append = (entry: unknown) => appendFileSync(options.transcriptPath, JSON.stringify(entry) + '\n');
    return {
      prompt: async (text, context) => {
        append({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } });
        append({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }); options.callbacks.syncHistory(); options.callbacks.modelTurn();
        await this.script(options.callbacks);
        append({ type: 'message', id: id(), timestamp: now(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }); options.callbacks.syncHistory();
      }, abort: async () => undefined, dispose() {},
    };
  }
}

test('recorded runs are read from a volume copy without writing to it and without starting a model', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-run-evaluation-'));
  const output = join(directory, 'report.json');
  let prompts = 0;
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('alice-password') }], piFactory: new RecordingPi(async callbacks => { prompts++; await callbacks.complete('Summarized.', []); }) });
  const actor = { kind: 'user' as const, principalId: 'alice', sessionId: '', csrfToken: '' };
  try {
    const project = service.createProject(actor, 'Evaluation');
    const conversation = service.createConversation(actor, project.projectId, { title: 'Recorded' });
    const intent = (): RunIntent => ({ clientRequestId: id(), intent: 'Summarize the board.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    const accepted = service.submit(actor, conversation.conversationId, intent());
    const end = Date.now() + 5000; while (service.getRun(actor, accepted.runId).run.phase !== 'terminal' && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
  } finally { await service.close(); }
  const copy = join(directory, 'snapshot.sqlite'); copyFileSync(join(directory, 'cloud', 'aimo.sqlite'), copy);
  const before = createHash('sha256').update(readFileSync(copy)).digest('hex');
  try {
    const records = readRecordedRuns(copy);
    assert.equal(records.length, 1);
    const projected = recordedRun(records[0]!);
    assert.equal(projected.scenario, 'Summarize the board.'); assert.ok(projected.modelTurns >= 1); assert.match(projected.bundle, /^sha256:/);
    const report = JSON.parse(main(['--database', copy, '--output', output]));
    assert.equal(report.groups.length, 1); assert.equal(report.groups[0].runs, 1); assert.equal(report.noProgressPolicy, 'observe-only');
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), report);
    assert.equal(createHash('sha256').update(readFileSync(copy)).digest('hex'), before, 'The evaluation never writes the volume copy.');
    assert.equal(prompts, 1, 'Evaluation starts no model.');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
