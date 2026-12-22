// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { defineDoc } from '@earendil-works/pi-durable';
import type { DocumentReader, Tx } from '@earendil-works/pi-durable';

export type PairCheckpoint = { pairId: string; linkSeq: number };

export const PairDoc = defineDoc<PairCheckpoint>({ checkpointWhen: () => false,
  kind: 'aimo.pair',
  version: 1,
  scope: 'session',
  initial: () => ({ pairId: '', linkSeq: 0 }),
});

function validPair(pair: Readonly<PairCheckpoint> | undefined): pair is Readonly<PairCheckpoint> {
  return pair !== undefined && typeof pair.pairId === 'string' && pair.pairId.trim().length > 0
    && Number.isSafeInteger(pair.linkSeq) && pair.linkSeq >= 0;
}

export async function readPair(reader: DocumentReader | Pick<Tx, 'doc'>, context: Context = BACKGROUND_CONTEXT): Promise<PairCheckpoint | undefined> {
  const pair = 'doc' in reader ? await reader.doc(PairDoc) : await reader.snapshot(PairDoc, context);
  return validPair(pair) ? { pairId: pair.pairId, linkSeq: pair.linkSeq } : undefined;
}

export async function advancePair(tx: Pick<Tx, 'doc'>, next: Readonly<PairCheckpoint>): Promise<PairCheckpoint> {
  if (!validPair(next)) throw new Error('Pair checkpoint requires a nonempty pairId and a nonnegative safe linkSeq');
  const pair = await tx.doc(PairDoc);
  if (pair.pairId && (pair.pairId !== next.pairId || next.linkSeq < pair.linkSeq)) {
    throw new Error(`Pair checkpoint cannot move from ${pair.pairId}/${pair.linkSeq} to ${next.pairId}/${next.linkSeq}`);
  }
  pair.pairId = next.pairId;
  pair.linkSeq = next.linkSeq;
  return { pairId: pair.pairId, linkSeq: pair.linkSeq };
}

export async function adoptPair(tx: Pick<Tx, 'doc'>, agreed: Readonly<PairCheckpoint>): Promise<PairCheckpoint> {
  if (!validPair(agreed)) throw new Error('Pair checkpoint requires a nonempty pairId and a nonnegative safe linkSeq');
  const pair = await tx.doc(PairDoc);
  if (agreed.linkSeq < pair.linkSeq) throw new Error(`Pair checkpoint cannot move back from ${pair.linkSeq} to ${agreed.linkSeq}`);
  pair.pairId = agreed.pairId;
  pair.linkSeq = agreed.linkSeq;
  return { pairId: pair.pairId, linkSeq: pair.linkSeq };
}

export function comparePair(ledger: Readonly<PairCheckpoint> | undefined, durable: Readonly<PairCheckpoint> | undefined): 'ok' | 'reconcile' {
  return validPair(ledger) && validPair(durable) && ledger.pairId === durable.pairId && ledger.linkSeq === durable.linkSeq
    ? 'ok' : 'reconcile';
}
