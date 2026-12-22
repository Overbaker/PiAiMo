// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { DatabaseSync } from 'node:sqlite';
import { readStorageLimits } from '../src/storage-limits.js';

const MIB = 1024 * 1024;
const fixtures = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/fixtures.json', import.meta.url), 'utf8'));
const event = fixtures.valid.find((entry: { name: string }) => entry.name === 'H7-event-replay').value;

test('whole-volume admission charges transcripts, orphan files and prospective bytes while retaining recovery records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-volume-budget-'));
  let store = new Store(directory, true, 32 * MIB, 2, MIB);
  try {
    store.put('request', 'stable-request', { hash: 'immutable', runId: 'original-run' });
    writeFileSync(join(directory, 'transcripts', 'history.jsonl'), Buffer.alloc(700_000));
    writeFileSync(join(directory, 'artifacts', 'orphan'), Buffer.alloc(400_000));
    assert.throws(() => store.admit(), /capacity/i);
    assert.deepEqual(store.require('request', 'stable-request'), { hash: 'immutable', runId: 'original-run' });
    store.put('execution', 'late-result', { outcome: 'unknown', retained: true });
    store.close(); store = new Store(directory, false, 32 * MIB, 2, MIB);
    assert.throws(() => store.admit(), /capacity/i);
    assert.equal((store.require<any>('execution', 'late-result')).retained, true);
    rmSync(join(directory, 'artifacts', 'orphan'));
    assert.doesNotThrow(() => store.admit());
    assert.throws(() => store.admit(400_000), /capacity/i);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('missing initialized data directories and substituted live volumes refuse new admission', () => {
  const parent = mkdtempSync(join(tmpdir(), 'aimo-volume-identity-'));
  const directory = join(parent, 'volume');
  const store = new Store(directory, true);
  try {
    store.put('request', 'original', { retained: true });
    rmSync(join(directory, 'transcripts'), { recursive: true });
    assert.throws(() => store.admit(), /storage|directory|missing/i);
    mkdirSync(join(directory, 'transcripts'));
    renameSync(directory, join(parent, 'original-volume'));
    mkdirSync(directory);
    writeFileSync(join(directory, 'initialized'), 'aimo-cloud/v1\n');
    writeFileSync(join(directory, 'aimo.sqlite'), '');
    assert.throws(() => store.admit(), /storage|volume|replaced|identity/i);
    assert.deepEqual(store.require('request', 'original'), { retained: true });
  } finally { store.close(); rmSync(parent, { recursive: true, force: true }); }
});

test('a missing required directory at restart is not silently recreated over an initialized store', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-volume-missing-child-'));
  const store = new Store(directory, true); store.close();
  rmSync(join(directory, 'uploads'), { recursive: true });
  let unexpected: Store | undefined;
  try {
    assert.throws(() => { unexpected = new Store(directory, true); }, /storage|directory|missing/i);
    assert.equal(existsSync(join(directory, 'uploads')), false);
  } finally { unexpected?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a replaced empty database cannot become a new accepting store under an old initialization marker', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-volume-empty-db-'));
  const store = new Store(directory, true); store.put('request', 'must-survive', { retained: true }); store.close();
  writeFileSync(join(directory, 'aimo.sqlite'), '');
  let unexpected: Store | undefined;
  try { assert.throws(() => { unexpected = new Store(directory, true); }, /storage|schema|identity|database/i); }
  finally { unexpected?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('volume traversal refuses links instead of charging or following another directory', () => {
  const parent = mkdtempSync(join(tmpdir(), 'aimo-volume-link-'));
  const store = new Store(join(parent, 'data'), true);
  try {
    writeFileSync(join(parent, 'outside'), 'private outside test bytes');
    symlinkSync(join(parent, 'outside'), join(store.directory, 'uploads', 'unexpected-link'));
    assert.throws(() => store.admit(), /storage|entry|link/i);
  } finally { store.close(); rmSync(parent, { recursive: true, force: true }); }
});

test('real SQLite FULL rolls back public events and new identities while retained keys survive reopen', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-sqlite-full-'));
  let store = new Store(directory, true);
  try {
    store.put('request', 'original', { hash: 'same', runId: 'original-run' });
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const pages = Number(store.db.prepare('PRAGMA page_count').get()!.page_count);
    store.db.exec('PRAGMA max_page_count=' + pages);
    let emitted = 0; store.events.on(event.conversationId, () => { emitted++; });
    assert.throws(() => store.transaction(() => {
      store.append(event.conversationId, event.type, event.payload, event.runId);
      store.put('request', 'must-not-commit', { text: 'x'.repeat(2 * MIB) });
    }), /full/i);
    assert.equal(emitted, 0); assert.equal(store.cursor(event.conversationId), 0);
    assert.equal(store.get('request', 'must-not-commit'), undefined);
    store.close(); store = new Store(directory);
    assert.deepEqual(store.require('request', 'original'), { hash: 'same', runId: 'original-run' });
    assert.equal(store.get('request', 'must-not-commit'), undefined);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('event retention trims replay only and keeps request identities through restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-event-retention-'));
  let store = new Store(directory, true, 32 * MIB, 2);
  try {
    store.put('request', 'retained-key', { hash: 'same', runId: 'same-run' });
    for (let n = 0; n < 4; n++) store.append(event.conversationId, event.type, event.payload, event.runId);
    assert.throws(() => store.replay(event.conversationId, 0), /snapshot/i);
    assert.equal(store.replay(event.conversationId, 2).length, 2);
    store.close(); store = new Store(directory, false, 32 * MIB, 2);
    assert.deepEqual(store.require('request', 'retained-key'), { hash: 'same', runId: 'same-run' });
    assert.equal(store.cursor(event.conversationId), 4);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a valid foreign SQLite database cannot substitute for the original volume even with identical table names', () => {
  const parent = mkdtempSync(join(tmpdir(), 'aimo-foreign-database-'));
  const original = new Store(join(parent, 'original'), true); original.put('request', 'keep', { original: true }); original.close();
  const foreign = new Store(join(parent, 'foreign'), true); foreign.close();
  copyFileSync(foreign.databasePath, original.databasePath);
  let unexpected: Store | undefined;
  try { assert.throws(() => { unexpected = new Store(original.directory); }, /identit/i); }
  finally { unexpected?.close(); rmSync(parent, { recursive: true, force: true }); }
});

test('coherent legacy v1 schema upgrades its volume identity while preserving prior deduplication records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-legacy-volume-'));
  for (const child of ['transcripts', 'artifacts', 'uploads', 'pi-config']) mkdirSync(join(directory, child));
  const legacy = new DatabaseSync(join(directory, 'aimo.sqlite'));
  legacy.exec('CREATE TABLE records(bucket TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(bucket,id));CREATE TABLE events(conversation_id TEXT NOT NULL,sequence INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(conversation_id,sequence));');
  legacy.prepare('INSERT INTO records VALUES(?,?,?)').run('request', 'legacy-key', JSON.stringify({ hash: 'old-hash', runId: 'old-run' })); legacy.close();
  writeFileSync(join(directory, 'initialized'), 'aimo-cloud/v1\n');
  let store = new Store(directory);
  try {
    assert.deepEqual(store.require('request', 'legacy-key'), { hash: 'old-hash', runId: 'old-run' });
    const identity = readFileSync(join(directory, 'volume.id'), 'utf8');
    store.close(); store = new Store(directory);
    assert.equal(readFileSync(join(directory, 'volume.id'), 'utf8'), identity);
    assert.deepEqual(store.require('request', 'legacy-key'), { hash: 'old-hash', runId: 'old-run' });
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a corrupt database and a missing paired identity fail without silently adopting fresh storage', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-corrupt-volume-'));
  const initial = new Store(directory, true); initial.put('request', 'must-survive', { retained: true }); initial.close();
  const paired = readFileSync(join(directory, 'volume.id'));
  rmSync(join(directory, 'volume.id'));
  assert.throws(() => new Store(directory, true), /storage|missing/i);
  assert.equal(existsSync(join(directory, 'volume.id')), false);
  writeFileSync(join(directory, 'volume.id'), paired);
  const corrupt = readFileSync(initial.databasePath); corrupt.fill(0xff, 0, 100); writeFileSync(initial.databasePath, corrupt);
  try {
    assert.throws(() => new Store(directory, true), /database|malformed|corrupt/i);
    assert.deepEqual(readFileSync(initial.databasePath), corrupt);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('deployment limit parsing rejects bypass values and keeps defaults for absent settings', () => {
  assert.deepEqual(readStorageLimits({}), {});
  assert.deepEqual(readStorageLimits({ AIMO_MAX_VOLUME_BYTES: '1048576', AIMO_RETAINED_EVENTS: '3' }), { maxVolumeBytes: 1048576, retainedEvents: 3 });
  for (const invalid of ['0', '-1', '1.5', 'Infinity', 'NaN', '9007199254740992', '1e20']) assert.throws(() => readStorageLimits({ AIMO_MAX_VOLUME_BYTES: invalid }), /positive safe integer/);
  const directory = mkdtempSync(join(tmpdir(), 'aimo-invalid-limits-'));
  try {
    for (const value of [0, -1, NaN, Infinity]) assert.throws(() => new Store(directory, true, 32 * MIB, 2, value), /positive safe integer/);
    assert.equal(existsSync(join(directory, 'aimo.sqlite')), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
