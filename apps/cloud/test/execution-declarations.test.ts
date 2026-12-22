// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 7.2: optional plan / visual declarations on execution calls are validated together, committed once before
// dispatch, recorded truthfully when refused, replayed by call identity and never accept a result by themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AiMoSessionService } from '../src/sessions.js';
import type { PiCallbacks } from '../src/pi.js';
import { projectTranscript } from '../src/pi.js';
import { CloudError, id } from '../src/store.js';
import { actor, account, eventually } from './support/round2.js';

test('7.2 declarations commit once and atomically before any dispatch; refusals are recorded and replay by call identity', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-declarations-'));
  const observed: Record<string, unknown> = {};
  let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account], taskProgress: true, piFactory: { history: projectTranscript, open: async options => ({
    prompt: async (_text, context) => {
      const callbacks = options.callbacks as Required<Pick<PiCallbacks, 'declare' | 'todo'>> & PiCallbacks;
      const runId = context.runId;
      const plan = () => service.progress.record(runId)!.plan;
      const executions = () => service.store.all<{ submit: { runId: string } }>('execution').filter(value => value.submit.runId === runId).length;
      const refused = async (callId: string, declarations: unknown, targetRef?: string) => {
        try { await callbacks.declare(callId, declarations as never, targetRef); return undefined; } catch (error) { return error instanceof CloudError ? error.error.code : String(error); }
      };
      await callbacks.todo('plan', { action: 'batch', steps: [{ key: 'a', subject: '读取场地', delivery: 'response' }, { key: 'b', subject: '生成体量', blockedBy: ['a'] }] });
      const revision = plan().revision;
      observed.unknownLeaf = await refused('call-unknown', { plan: { start: 9 } });
      observed.blockedLeaf = await refused('call-blocked', { plan: { start: 2 } });
      // A valid plan declaration with an invalid visual declaration rolls back as a whole.
      observed.mixed = await refused('call-mixed', { plan: { start: 1 }, visual: { title: '立面', criteria: ['窗墙比'] } }, 'unknown-target');
      observed.untargetedVisual = await refused('call-visual', { visual: { title: '立面', criteria: ['窗墙比'] } });
      observed.afterRefusals = { revision: plan().revision === revision, statuses: plan().steps.map(step => step.status), executions: executions() };
      observed.replayRefused = await refused('call-unknown', { plan: { start: 9 } });
      observed.conflict = await refused('call-unknown', { plan: { start: 1 } });
      // Recovery is a new call with a corrected declaration.
      observed.accepted = await refused('call-ok', { plan: { start: 1 } });
      const accepted = plan().revision;
      observed.replayAccepted = await refused('call-ok', { plan: { start: 1 } });
      let seed = 731; const targetConflicts: unknown[] = [];
      for (let i = 0; i < 30; i++) {
        seed = seed * 16807 % 2147483647;
        targetConflicts.push(await refused('call-ok', { plan: { start: 1 } }, 'different-' + seed));
        observed.replayExecutions = executions();
      }
      observed.targetConflicts = targetConflicts;
      try { await callbacks.declare('call-ok', { plan: { start: 1 } }, undefined, { name: 'aimo_execute', operationOrCode: { kind: 'operation', name: 'changed' } }); }
      catch (error) { observed.actionConflict = (error as CloudError).error.code; }
      observed.afterAccept = { status: plan().steps[0]!.status, replayKeptRevision: plan().revision === accepted, executions: executions() };
      // A completion declaration never verifies by itself: without the delivered answer the leaf stays unverified.
      observed.unverifiedCompletion = await refused('call-complete', { plan: { complete: 1, start: 2 } });
      observed.afterCompletion = plan().steps.map(step => step.status);
      finished();
    },
    abort: async () => undefined, dispose: () => undefined,
  }) } });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = service.createProject(actor, 'Declarations'), conversation = service.createConversation(actor, project.projectId, { title: 'Declarations' });
  service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: '读取场地后生成体量', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await done;
  assert.equal(observed.unknownLeaf, 'plan_declaration_rejected');
  assert.equal(observed.blockedLeaf, 'plan_declaration_rejected', 'a leaf whose dependency is unverified cannot start');
  assert.ok(observed.mixed, 'an invalid visual declaration refuses the whole call');
  assert.equal(observed.untargetedVisual, 'target_required');
  assert.deepEqual(observed.afterRefusals, { revision: true, statuses: ['pending', 'pending'], executions: 0 }, 'zero plan change and zero dispatch after refusals');
  assert.equal(observed.replayRefused, 'plan_declaration_rejected', 'a replay returns the recorded refusal without reapplying');
  assert.equal(observed.conflict, 'declaration_call_conflict');
  assert.deepEqual(observed.targetConflicts, Array(30).fill('declaration_call_conflict'));
  assert.equal(observed.replayExecutions, 0);
  assert.equal(observed.actionConflict, 'declaration_call_conflict');
  assert.equal(observed.accepted, undefined);
  assert.equal(observed.replayAccepted, undefined);
  assert.deepEqual(observed.afterAccept, { status: 'running', replayKeptRevision: true, executions: 0 });
  assert.ok(observed.unverifiedCompletion, 'completing needs verified evidence, not a declaration');
  assert.deepEqual(observed.afterCompletion, ['running', 'pending']);
  const records = service.store.all<{ toolCallId: string; accepted: boolean }>('task_declaration').map(value => [value.toolCallId, value.accepted]).sort();
  assert.deepEqual(records, [['call-blocked', false], ['call-complete', false], ['call-mixed', false], ['call-ok', true], ['call-unknown', false], ['call-visual', false]]);
  await eventually(() => service.store.all<{ modelState: string }>('run').every(value => value.modelState === 'stopped'), 'run stops');
});
