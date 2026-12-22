// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationRecord } from '../src/records.js';
import { branchPath, parseTranscript, pendingToolCallsAt, rebuildBoundary } from '../src/transcript-boundaries.js';
import { actor, eventually, newTask, serviceAt } from './support/round2.js';
import { textOnlyPi } from './support/text-only-pi.js';
import { id } from '../src/store.js';

test('each finished run is sealed in the Pi transcript before it is published', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-boundaries-'));
  const service = serviceAt(join(directory, 'data'), await textOnlyPi(directory), true);
  try {
    const task = newTask(service), conversationId = task.conversation.conversationId;
    const first = service.submit(actor, conversationId, task.intent);
    await eventually(() => service.getRun(actor, first.runId).run.phase === 'terminal', 'first run');
    const second = service.submit(actor, conversationId, { ...task.intent, clientRequestId: id(), intent: 'Second request.' });
    await eventually(() => service.getRun(actor, second.runId).run.phase === 'terminal', 'second run');

    const transcript = service.store.require<ConversationRecord>('conversation', conversationId).transcriptPath;
    const path = branchPath(parseTranscript(readFileSync(transcript, 'utf8')).entries);
    for (const runId of [first.runId, second.runId]) {
      const run = service.getRun(actor, runId).run;
      assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
      const boundary = rebuildBoundary(path, runId)!;
      assert.deepEqual(run.transcriptBoundary, boundary, 'the published boundary equals the one rebuilt from markers');
      assert.equal(boundary.attempts, 1);
      const end = path.findIndex(entry => entry.id === boundary.endEntryId), turn = path.findIndex(entry => entry.id === boundary.lastCompleteTurnEntryId);
      assert.ok(end > turn && turn > path.findIndex(entry => entry.id === boundary.startEntryId));
      assert.equal(pendingToolCallsAt(path, end), 0);
    }
    const firstEnd = path.findIndex(entry => entry.id === service.getRun(actor, first.runId).run.transcriptBoundary!.endEntryId);
    const secondStart = path.findIndex(entry => entry.id === service.getRun(actor, second.runId).run.transcriptBoundary!.startEntryId);
    assert.ok(firstEnd < secondStart, 'the next run starts after the previous run was sealed');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
