// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import type { CodemodeAttempt, CodemodeCallRecord } from '@aimo/host-api';
import { journalSummary } from '../src/codemode/journal.js';

const attempt = fc.record({
  tool: fc.constantFrom<CodemodeAttempt['tool']>('read', 'write', 'edit', 'bash', 'aimo_execute', 'aimo_execution'),
  state: fc.constantFrom<CodemodeAttempt['state']>('queued', 'running', 'ok', 'error', 'cancelled', 'rejected'),
  identityKey: fc.string({ maxLength: 4000 }), executionId: fc.string({ maxLength: 4000 }), error: fc.string({ maxLength: 4000 }),
});

test('P37: journal summaries stay within 2000 serialized characters with explicit omitted counts', () => {
  fc.assert(fc.property(fc.array(attempt, { maxLength: 64 }), attempts => {
    const record: CodemodeCallRecord = { callId: 'outer', scriptDigest: 'digest', state: 'interrupted', journalPath: '/scratch/codemode/outer.journal.json',
      attempts: attempts.map((attempt, index) => ({ ...attempt, ordinal: index + 1, callId: `outer#${index + 1}`, argumentDigest: 'digest' })) };
    const summary = journalSummary(record);
    assert.ok(JSON.stringify(summary).length <= 2000);
    assert.equal(summary.journalPath, record.journalPath);
    assert.equal(summary.attemptsOmitted + summary.lastAttempts.length, attempts.length);
    assert.equal(summary.executionsOmitted + summary.executions.length, attempts.length);
    assert.equal(Object.values(summary.counts).reduce((sum, count) => sum + count, 0), attempts.length);
    for (const execution of summary.executions) {
      const original = record.attempts[execution.ordinal - 1]!;
      assert.equal(execution.identityKey, original.identityKey); assert.equal(execution.executionId, original.executionId);
    }
  }), { seed: 3737, numRuns: 300 });
});

test('64 admitted attempts retain every complete identity in the journal and bound the summary', () => {
  const record: CodemodeCallRecord = { callId: 'outer', scriptDigest: 'digest', state: 'ok', journalPath: '/scratch/codemode/outer.journal.json',
    attempts: Array.from({ length: 64 }, (_, index) => ({ ordinal: index + 1, callId: `outer#${index + 1}`, tool: 'aimo_execute', argumentDigest: 'a'.repeat(64),
      identityKey: 'i'.repeat(64), executionId: `execution-${index}-${'e'.repeat(64)}`, state: 'ok' })) };
  const original = structuredClone(record);
  const summary = journalSummary(record);
  assert.ok(JSON.stringify(summary).length <= 2000);
  assert.ok(summary.executionsOmitted > 0);
  assert.deepEqual(record, original);
});
