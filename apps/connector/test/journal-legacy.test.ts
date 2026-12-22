// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Journal, type JournalRecord } from '../src/journal.js';
import { ConnectorEngine, type EngineEvent } from '../src/engine.js';
import { FakeAdapter, submit, success } from './helpers.js';

for (const mixed of [false, true]) test(`previous Connector journal ${mixed ? 'mixed with hash payload records' : 'upgrades'}: read, replay, recover and reopen without redispatch`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-journal-'));
  const filename = join(directory, 'journal.sqlite');
  const old = new DatabaseSync(filename);
  old.exec(readFileSync(new URL('./fixtures/journal-65e4e81.sql', import.meta.url), 'utf8'));
  const originals = old.prepare('SELECT record FROM executions ORDER BY id').all().map(row => JSON.parse(String(row.record)) as JournalRecord);
  assert.equal(old.prepare("SELECT name FROM sqlite_master WHERE name='execution_payloads'").get(), undefined);
  old.close();
  let journal = new Journal(filename, 'test-identity');
  try {
    for (const row of originals) assert.deepEqual(journal.get(row.executionId), row, 'migration preserves every durable field');
    const legacy = journal.get('legacy-recovery')!;
    assert.equal((legacy.raw!.Payload as { preserved: string }).preserved, 'legacy-payload-'.repeat(5000));
    assert.equal(journal.unsettledCount(), 2);
    assert.equal(journal.unsettledSnapshots().length, 2);
    const stored = (id: string) => JSON.parse(String(journal.db.prepare('SELECT record FROM executions WHERE id=?').get(id)!.record));
    assert.deepEqual(Object.keys(stored('legacy-recovery').payloadHashes).sort(), ['lastQuery', 'raw', 'rawFrame']);
    assert.equal(stored('legacy-terminal').payloadHashes, undefined, 'small legacy record remains inline');
    const adapter = new FakeAdapter();
    const engine = new ConnectorEngine('device-one', journal, adapter);
    const events: EngineEvent[] = []; engine.onEvent = event => events.push(structuredClone(event));
    for (const row of originals) await engine.submit(row.submit!);
    await engine.drain();
    assert.equal(adapter.dispatched.length, 0, 'replayed identities cannot dispatch again');
    assert.ok(events.some(event => event.kind === 'execution.result' && event.payload.snapshot.executionId === 'legacy-terminal'));
    let newId: string | undefined;
    if (mixed) {
      const input = await submit(); newId = input.executionId;
      const row = journal.reserve(input).row;
      journal.beginDispatch(newId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId } }, Date.now());
      journal.update(newId, current => { current.raw = { ...success(current.snapshot.routerRunId), Payload: { current: 'new-payload-'.repeat(7000) } }; });
      assert.ok(stored(newId).payloadHashes.raw);
      // Simulate restart with both old inline and new hash-referenced records on disk.
      journal.close(); journal = new Journal(filename, 'test-identity');
    }
    const recovered = new ConnectorEngine('device-one', journal, adapter);
    recovered.onEvent = event => events.push(structuredClone(event));
    await recovered.recover();
    for (const id of ['legacy-recovery', ...(newId ? [newId] : [])]) {
      const row = journal.get(id)!;
      assert.equal(row.snapshot.outcome, 'succeeded');
      assert.equal(row.snapshot.resultCompleteness, 'complete');
      assert.equal(row.result!.sourceEvidence, 'router_response');
      assert.ok(row.snapshot.artifactRefs.length > 0);
    }
    assert.deepEqual(journal.get('legacy-terminal'), originals.find(row => row.executionId === 'legacy-terminal'));
    assert.deepEqual(journal.get('legacy-recovery')!.raw, legacy.raw);
    assert.deepEqual(journal.get('legacy-recovery')!.rawFrame, legacy.rawFrame);
    assert.deepEqual(journal.get('legacy-recovery')!.lastQuery, legacy.lastQuery);
    assert.equal(adapter.queried.length, 0, 'durable response recovers even after the Router has lost its history');
    assert.equal(adapter.dispatched.length, 0);
    assert.ok(adapter.artifacts.outputs.some(output => output.bytes.includes(Buffer.from('legacy-payload-'))));
    const before = journal.all(); journal.close(); journal = new Journal(filename, 'test-identity');
    assert.deepEqual(journal.all(), before, 'second open preserves mixed payload formats and outcomes');
    for (const row of before) journal.acknowledge(row.executionId, row.snapshot.revision);
    assert.equal(journal.unsettledCount(), 0);
  } finally { journal.close(); rmSync(directory, { recursive: true, force: true }); }
});
