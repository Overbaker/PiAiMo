// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationRecord } from '../src/records.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt, waitForAbort } from './support/round2.js';

for (const damage of ['missing', 'empty', 'headerless', 'middle-corrupt', 'header-only'] as const) {
  test(`initialized Pi history ${damage} refuses resume without starting a second model or discarding task identity`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aimo-transcript-integrity-'));
    const pi = new ManagedPiFactory(async (_manager, _callbacks, _context, signal) => waitForAbort(signal));
    let service = serviceAt(directory, pi, true);
    try {
      const task = newTask(service);
      const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
      await eventually(() => pi.prompts.length === 1, 'Initial test message was not persisted');
      const conversation = service.store.require<ConversationRecord>('conversation', task.conversation.conversationId);
      const original = readFileSync(conversation.transcriptPath, 'utf8');
      await service.close();
      const lines = original.trimEnd().split('\n');
      if (damage === 'missing') rmSync(conversation.transcriptPath);
      if (damage === 'empty') writeFileSync(conversation.transcriptPath, '');
      if (damage === 'headerless') writeFileSync(conversation.transcriptPath, lines.slice(1).join('\n') + '\n');
      if (damage === 'middle-corrupt') writeFileSync(conversation.transcriptPath, lines[0] + '\n{broken-entry\n' + lines.slice(1).join('\n') + '\n');
      if (damage === 'header-only') writeFileSync(conversation.transcriptPath, lines[0] + '\n');
      const resumedPi = new ManagedPiFactory(async () => { throw new Error('Damaged history must not prompt'); });
      service = serviceAt(directory, resumedPi);
      const before = service.getRun(actor, receipt.runId).run;
      assert.throws(() => service.resume(actor, receipt.runId, { resumeRequestId: 'resume-damaged-history', expectedRunRevision: before.revision }), /transcript|history/i);
      assert.equal(service.getRun(actor, receipt.runId).run.revision, before.revision);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(resumedPi.opens, 0);
      assert.equal(service.store.all('execution').length, 0);
    } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
  });
}
