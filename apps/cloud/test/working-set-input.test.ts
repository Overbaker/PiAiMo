// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ConversationWorkingSet } from '@aimo/contracts';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { id } from '../src/store.js';

for (const mode of ['answer', 'replace', 'decision'] as const) test(`AI working-set wait resumes with the effective scope after user ${mode}`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-scope-input-')); let received: ConversationWorkingSet | undefined;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    received = await callbacks.workingSet!({ expectedRevision: 0, entries: [], routingMode: 'fixed', reason: '固定当前参考范围' }, undefined, 'scope-tool') as ConversationWorkingSet;
    await callbacks.complete('Scope confirmed.', []);
  });
  const service = serviceAt(directory, factory, true);
  try {
    const task = newTask(service); const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'waiting_input', 'Working-set question did not open');
    const waiting = service.getRun(actor, receipt.runId); const input = waiting.run.inputRequest!;
    if (mode === 'answer') service.answer(actor, receipt.runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'working_set', kind: 'choice', optionId: 'accept' }] });
    else if (mode === 'replace') service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, entries: [], routingMode: 'auto' });
    else service.decideWorkingSet(actor, task.conversation.conversationId, { proposalId: waiting.workingSetProposalId!, expectedRevision: 0, accept: true });
    await eventually(() => !!received, 'Working-set tool stayed blocked');
    assert.equal(received!.revision, 1); assert.equal(received!.routingMode, mode === 'replace' ? 'auto' : 'fixed');
    assert.equal(service.store.all('input_answer').length, 1);
    assert.throws(() => service.answer(actor, receipt.runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'working_set', kind: 'choice', optionId: 'accept' }] }));
    assert.equal(service.store.all('execution').length, 0);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
