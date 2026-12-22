// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecuteInput, ExecutionIntent } from '@aimo/host-api';
import type { ExecutionRecord } from '../src/records.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { context, fixture, operation, resolved, write } from './host-l0-fixture.js';

test('Durable ledger preserves server-catalog read-only indexes for native operations and mixed sequences', async () => {
  const f = await fixture();
  try {
    f.store.put('run', 'run', { projectId: context.projectId, principalId: context.principalId, run: { conversationId: context.conversationId } });
    const inputs: Array<{ input: ExecuteInput; expected: number[] }> = [
      { input: operation, expected: [0] },
      { input: write, expected: [] },
      { input: { targetRef: 'target', call: { kind: 'sequence', expectedGeneration: 1, steps: [{ kind: 'operation', name: 'read', version: '1' }, { kind: 'operation', name: 'write', version: '1' }, { kind: 'operation', name: 'read', version: '1' }] } }, expected: [0, 2] },
    ];
    for (const [index, entry] of inputs.entries()) {
      const prepared = await f.admission.prepare(context, { taskId: 'task', callId: 'read-authority-' + index }, entry.input);
      assert.equal(prepared.ok, true);
      if (!prepared.ok) throw Error(prepared.error.message);
      const id = createLedgerExecution(f.store, {} as never, 'run', context, prepared.value, resolved);
      const record = f.store.require<ExecutionRecord>('execution', id);
      assert.deepEqual(record.readOnlySteps, entry.expected);
      assert.equal(record.sent, false, 'recording evidence provenance does not dispatch work');
    }
  } finally { await f.close(); }
});

test('caller-supplied read-only labels and code descriptions cannot acquire read authority', async () => {
  const f = await fixture();
  try {
    f.store.put('run', 'run', { projectId: context.projectId, principalId: context.principalId, run: { conversationId: context.conversationId } });
    const prepared = await f.admission.prepare(context, { taskId: 'task', callId: 'write' }, write);
    assert.equal(prepared.ok, true); if (!prepared.ok) throw Error(prepared.error.message);
    const forged = structuredClone(prepared.value) as ExecutionIntent & { readOnlySteps: number[] };
    forged.readOnlySteps = [0];
    (forged.normalizedCommand as Record<string, unknown>).readOnlySteps = [0];
    (forged.input.call as unknown as Record<string, unknown>).mutability = 'read_only';
    const writeId = createLedgerExecution(f.store, {} as never, 'run', context, forged, resolved);
    assert.deepEqual(f.store.require<ExecutionRecord>('execution', writeId).readOnlySteps, []);
    const code = { ...forged, identity: { taskId: 'task', callId: 'code' }, input: { targetRef: 'target', call: { kind: 'code', lane: 'CSharpCode', description: 'read_only measurement', source: 'return null;', expectedGeneration: 1 } } } as ExecutionIntent;
    const codeId = createLedgerExecution(f.store, { createCode: () => ({ artifactId: 'code-artifact', version: 1 }) }, 'run', context, code, resolved, 'return null;');
    assert.deepEqual(f.store.require<ExecutionRecord>('execution', codeId).readOnlySteps, []);
    const unknown = structuredClone(resolved);
    delete unknown.catalog.operations[0]!.mutability;
    const readPrepared = await f.admission.prepare(context, { taskId: 'task', callId: 'unknown' }, operation);
    assert.equal(readPrepared.ok, true); if (!readPrepared.ok) throw Error(readPrepared.error.message);
    const unknownId = createLedgerExecution(f.store, {} as never, 'run', context, readPrepared.value, unknown);
    assert.deepEqual(f.store.require<ExecutionRecord>('execution', unknownId).readOnlySteps, []);
  } finally { await f.close(); }
});
