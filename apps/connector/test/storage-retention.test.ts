// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 5.7 / H7-idempotency-retention / H7-missing-journal: declared Connector capacity and retention.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../src/journal.js';
import { ConnectorEngine } from '../src/engine.js';
import { CloudArtifacts } from '../src/artifacts.js';
import { connectorStorageDeclaration, pruneWorkspace, settled } from '../src/storage-policy.js';
import { FakeAdapter, submit } from './helpers.js';

test('declared Connector bounds are the ones the implementation enforces', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-storage-declared-'));
  try {
    const journal = new Journal(join(directory, 'journal.sqlite'), 'declared', true);
    assert.equal(journal.capacity, connectorStorageDeclaration.journal.maxExecutions);
    assert.equal(journal.diagnosticCapacity, connectorStorageDeclaration.diagnostics.maxRecords);
    const artifacts = new CloudArtifacts('https://cloud.fixture', 'credential', join(directory, 'workspace'), journal);
    assert.equal(artifacts.maxBytes, connectorStorageDeclaration.transfer.maxFileBytes);
    journal.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('workspace retention removes only settled run files and keeps every deduplication record', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-storage-retention-'));
  const workspace = join(directory, 'workspace'); mkdirSync(workspace);
  const outside = join(directory, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'keep.txt'), 'not workspace content');
  const journal = new Journal(join(directory, 'journal.sqlite'), 'retention', true);
  const adapter = new FakeAdapter(); const engine = new ConnectorEngine('device-one', journal, adapter);
  try {
    const done = await submit(); const pending = await submit();
    await engine.submit(done); await engine.submit(pending); await engine.drain();
    const doneRow = journal.get(done.executionId)!; const pendingRow = journal.get(pending.executionId)!;
    engine.acknowledge(done.executionId, doneRow.snapshot.revision);
    assert.equal(settled(journal.get(done.executionId)!), true);
    assert.equal(settled(journal.get(pending.executionId)!), false, 'An unacknowledged result is still a delivery obligation.');
    for (const row of [doneRow, pendingRow]) { mkdirSync(join(workspace, row.snapshot.routerRunId!)); writeFileSync(join(workspace, row.snapshot.routerRunId!, 'output.png'), 'bytes'); }
    mkdirSync(join(workspace, 'unrelated')); writeFileSync(join(workspace, 'loose.bin'), 'x');
    const linked = await submit(); await engine.submit(linked); await engine.drain();
    const linkedRow = journal.get(linked.executionId)!; engine.acknowledge(linked.executionId, linkedRow.snapshot.revision);
    symlinkSync(outside, join(workspace, linkedRow.snapshot.routerRunId!), 'dir');

    assert.deepEqual(pruneWorkspace(journal, workspace), { removed: [], kept: 2, unmapped: 3 }, 'Nothing is younger than the declared retention age.');
    const later = Date.now() + connectorStorageDeclaration.workspace.retentionMs + 1;
    const pruned = pruneWorkspace(journal, workspace, { now: later });
    assert.deepEqual(pruned.removed, [doneRow.snapshot.routerRunId]);
    assert.equal(existsSync(join(workspace, pendingRow.snapshot.routerRunId!, 'output.png')), true);
    assert.equal(existsSync(join(outside, 'keep.txt')), true, 'A link is never followed or removed.');
    assert.equal(existsSync(join(workspace, 'unrelated')), true);

    const kept = journal.get(done.executionId)!;
    assert.deepEqual([kept.submit!.requestDigest, kept.snapshot.routerRunId, kept.raw], [doneRow.submit!.requestDigest, doneRow.snapshot.routerRunId, doneRow.raw]);
    const repeated = await engine.submit(done); await engine.drain();
    assert.equal(repeated.dispatchState, 'terminal'); assert.equal(adapter.dispatched.length, 3, 'An old key after content cleanup is not a new task.');
    await assert.rejects(engine.submit(await submit({ executionId: done.executionId, agentId: 'another-agent' })), /another immutable request/);
  } finally { journal.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('capacity refuses new admission across restart while old keys resolve to their original records', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-storage-capacity-'));
  const path = join(directory, 'journal.sqlite');
  let journal = new Journal(path, 'capacity', true, 1);
  try {
    let adapter = new FakeAdapter(); let engine = new ConnectorEngine('device-one', journal, adapter);
    const first = await submit(); await engine.submit(first); await engine.drain();
    journal.close(); journal = new Journal(path, 'capacity', false, 1);
    adapter = new FakeAdapter(); engine = new ConnectorEngine('device-one', journal, adapter);
    await assert.rejects(engine.submit(await submit()), (error: { code?: string }) => error.code === 'journal_capacity');
    const again = await engine.submit(first); await engine.drain();
    assert.equal(again.dispatchState, 'terminal'); assert.equal(adapter.dispatched.length, 0);
    assert.equal(journal.all().length, 1);
  } finally { journal.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a missing or corrupt journal refuses to open instead of starting empty', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-storage-volume-'));
  try {
    assert.throws(() => new Journal(join(directory, 'journal.sqlite'), 'volume'), (error: { code?: string }) => error.code === 'journal_missing');
    assert.equal(existsSync(join(directory, 'journal.sqlite')), false);
    writeFileSync(join(directory, 'corrupt.sqlite'), Buffer.alloc(4096, 0x5a));
    assert.throws(() => new Journal(join(directory, 'corrupt.sqlite'), 'volume'));
    const other = new Journal(join(directory, 'other.sqlite'), 'first-pairing', true); other.close();
    assert.throws(() => new Journal(join(directory, 'other.sqlite'), 'second-pairing'), (error: { code?: string }) => error.code === 'journal_identity_mismatch');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
