// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import fc from 'fast-check';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { adoptPair, advancePair, comparePair, openDurableStorage, readPair } from '../src/index.js';
import type { PairCheckpoint } from '../src/index.js';
import { withDirectory } from './helpers.js';

it('persists a session pair checkpoint across reopen and compares mismatched restores', () => withDirectory(async directory => {
  const path = join(directory, 'durable.sqlite');
  const options = { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry: createRegistry() };
  let harness = await Harness.open(await openDurableStorage(path), options, BACKGROUND_CONTEXT);
  const checkpoint = { pairId: 'pair-one', linkSeq: 10 };
  try {
    assert.equal(await readPair(harness), undefined);
    const root = await harness.root(BACKGROUND_CONTEXT);
    await root.commit(async tx => {
      await advancePair(tx, checkpoint);
      assert.deepEqual(await readPair(tx), checkpoint);
      await tx.appendEntry(root.id, { kind: 'linked' });
    }, BACKGROUND_CONTEXT);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
  harness = await Harness.open(await openDurableStorage(path), options, BACKGROUND_CONTEXT);
  try {
    const durable = await readPair(harness);
    assert.deepEqual(durable, checkpoint);
    assert.equal(comparePair(checkpoint, durable), 'ok');
    assert.equal(comparePair({ ...checkpoint, linkSeq: 11 }, durable), 'reconcile');
    assert.equal(comparePair({ ...checkpoint, linkSeq: 9 }, durable), 'reconcile');
    assert.equal(comparePair({ ...checkpoint, pairId: 'restored-other-pair' }, durable), 'reconcile');
    assert.equal(comparePair(undefined, durable), 'reconcile');
    assert.equal(comparePair(undefined, undefined), 'reconcile');
    const other = await harness.createConversation({ ownership: { kind: 'ownerless' } }, BACKGROUND_CONTEXT);
    assert.deepEqual(await other.commit(tx => readPair(tx), BACKGROUND_CONTEXT), checkpoint);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
}));

it('rolls back the pair checkpoint with its link commit and refuses regression or re-pairing', async () => {
  const harness = await Harness.open(new MemoryStorage(), { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const initial = { pairId: 'pair-one', linkSeq: 0 };
    await root.commit(tx => advancePair(tx, initial), BACKGROUND_CONTEXT);
    await assert.rejects(root.commit(async tx => {
      await advancePair(tx, { ...initial, linkSeq: 1 });
      throw new Error('link failed');
    }, BACKGROUND_CONTEXT), /link failed/);
    assert.deepEqual(await readPair(harness), initial);
    await root.commit(tx => advancePair(tx, { ...initial, linkSeq: 2 }), BACKGROUND_CONTEXT);
    await root.commit(tx => advancePair(tx, { ...initial, linkSeq: 2 }), BACKGROUND_CONTEXT);
    for (const next of [{ ...initial, linkSeq: 1 }, { ...initial, pairId: 'new-pair', linkSeq: 3 }, { ...initial, linkSeq: -1 }]) {
      await assert.rejects(root.commit(tx => advancePair(tx, next), BACKGROUND_CONTEXT), /Pair checkpoint/);
    }
    assert.deepEqual(await readPair(harness), { ...initial, linkSeq: 2 });
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

it('pair agreement is symmetric, and every sequence or identity mismatch requires reconciliation', () => {
  fc.assert(fc.property(fc.uuid(), fc.uuid(), fc.nat(), fc.nat(), (firstId, secondId, firstSeq, secondSeq) => {
    const first = { pairId: firstId, linkSeq: firstSeq };
    const second = { pairId: secondId, linkSeq: secondSeq };
    assert.equal(comparePair(first, first), 'ok');
    assert.equal(comparePair(first, second), comparePair(second, first));
    assert.equal(comparePair(first, second), firstId === secondId && firstSeq === secondSeq ? 'ok' : 'reconcile');
  }), { seed: 20261007, numRuns: 100 });
  for (const invalid of [{ pairId: '', linkSeq: 0 }, { pairId: 'pair', linkSeq: -1 }, { pairId: 'pair', linkSeq: NaN }]) {
    assert.equal(comparePair(invalid, invalid), 'reconcile');
  }
});

it('compares independently restored ledger and Durable databases without modifying either', () => withDirectory(async directory => {
  const ledger = new DatabaseSync(join(directory, 'ledger.sqlite'));
  ledger.exec('CREATE TABLE pair (pairId TEXT NOT NULL, linkSeq INTEGER NOT NULL)');
  ledger.prepare('INSERT INTO pair VALUES (?, ?)').run('paired', 8);
  const harness = await Harness.open(await openDurableStorage(join(directory, 'durable.sqlite')), {
    settings: { progress: { persistWithinMs: 0 } },
    models: createModels(), registry: createRegistry(),
  }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    await root.commit(tx => advancePair(tx, { pairId: 'paired', linkSeq: 10 }), BACKGROUND_CONTEXT);
    const restoredLedger = ledger.prepare('SELECT pairId, linkSeq FROM pair').get() as PairCheckpoint;
    const durable = await readPair(harness);
    assert.equal(comparePair(restoredLedger, durable), 'reconcile');
    assert.deepEqual(await readPair(harness), durable);
    assert.deepEqual({ ...ledger.prepare('SELECT pairId, linkSeq FROM pair').get() }, { pairId: 'paired', linkSeq: 8 });
    assert.deepEqual((await harness.inspect(BACKGROUND_CONTEXT)).tasks, []);
  } finally {
    ledger.close();
    await harness.close(BACKGROUND_CONTEXT);
  }
}));

it('reconciliation adopts the agreed pair id but never moves linkSeq back', async () => {
  const harness = await Harness.open(new MemoryStorage(), { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    await root.commit(tx => advancePair(tx, { pairId: 'restored', linkSeq: 7 }), BACKGROUND_CONTEXT);
    await assert.rejects(root.commit(tx => advancePair(tx, { pairId: 'ledger', linkSeq: 9 }), BACKGROUND_CONTEXT), /Pair checkpoint/);
    await assert.rejects(root.commit(tx => adoptPair(tx, { pairId: 'ledger', linkSeq: 6 }), BACKGROUND_CONTEXT), /move back/);
    await root.commit(tx => adoptPair(tx, { pairId: 'ledger', linkSeq: 9 }), BACKGROUND_CONTEXT);
    assert.deepEqual(await readPair(harness, BACKGROUND_CONTEXT), { pairId: 'ledger', linkSeq: 9 });
    assert.equal(comparePair({ pairId: 'ledger', linkSeq: 9 }, await readPair(harness, BACKGROUND_CONTEXT)), 'ok');
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});
