// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import type { CallIdentity } from '@aimo/host-api';
import { canonicalJson } from '@aimo/contracts';
import { CloudError } from '../store.js';
import type { Store } from '../store.js';
import type { RhinoOutputBinding } from './rhino-output.js';
import type { AffectedTarget } from './affected-targets.js';
import type { SaveDestination } from './save-destinations.js';
import { installExecutionIdentitySchema } from './ledger-schema.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type GenerationBasis = { expectedGeneration?: number; afterReceipt?: string };
export type OperationCommand = GenerationBasis & {
  kind: 'operation'; name: string; version: string; parameters?: Record<string, Json>; managedOutput?: { name: string };
};
export type ExecutionCommand = {
  targetRef: string;
  inputBindings?: import('@aimo/contracts').InputBinding[];
  rhinoOutput?: RhinoOutputBinding;
  affectedTargets?: AffectedTarget[];
  saveDestinations?: SaveDestination[];
  call: OperationCommand | (GenerationBasis & {
    kind: 'code'; lane: string; codeSha256: string; description: string; codeArtifactRef?: import('@aimo/contracts').ArtifactRef; supportFiles?: { path: string; sha256: string; artifactRef?: import('@aimo/contracts').ArtifactRef }[];
  }) | (GenerationBasis & { kind: 'sequence'; steps: OperationCommand[] });
};

const sha256 = (value: unknown): string => 'sha256:' + createHash('sha256').update(canonicalJson(value)).digest('hex');

export interface NormalizedCommand { targetRef: string; call: Record<string, Json>; rhinoOutput?: RhinoOutputBinding; affectedTargets?: AffectedTarget[]; saveDestinations?: SaveDestination[] }

export function normalizeCommand({ targetRef, call, rhinoOutput, affectedTargets, saveDestinations, inputBindings }: ExecutionCommand): NormalizedCommand {
  const basis = {
    expectedGeneration: call.expectedGeneration ?? null,
    afterReceipt: call.afterReceipt ?? null,
  };
  let normalizedCall;
  switch (call.kind) {
    case 'operation':
      normalizedCall = { kind: call.kind, name: call.name, version: call.version, parameters: call.parameters ?? {},
        ...(call.managedOutput ? { managedOutput: call.managedOutput } : {}), ...basis };
      break;
    case 'code':
      normalizedCall = {
        kind: call.kind, lane: call.lane, codeSha256: call.codeSha256, description: call.description, ...(call.codeArtifactRef ? { codeArtifactRef: call.codeArtifactRef } : {}), ...(call.supportFiles?.length ? { supportFiles: call.supportFiles } : {}),
        ...basis,
      };
      break;
    case 'sequence':
      normalizedCall = { kind: call.kind, steps: call.steps.map(step => normalizeCommand({ targetRef, call: step }).call), ...basis };
      break;
  }
  return JSON.parse(canonicalJson({ targetRef, call: normalizedCall, ...(inputBindings?.length ? { inputBindings } : {}), ...(rhinoOutput ? { rhinoOutput } : {}), ...(affectedTargets ? { affectedTargets } : {}), ...(saveDestinations?.length ? { saveDestinations } : {}) })) as NormalizedCommand;
}

export function commandDigest(command: NormalizedCommand): string {
  return sha256(command);
}

export interface ExecutionIdentity extends CallIdentity {
  tenant: string;
  projectId: string;
  conversationId: string;
}

export function identityKey({ tenant, projectId, conversationId, taskId, callId }: ExecutionIdentity): string {
  return sha256({ tenant, projectId, conversationId, taskId, callId });
}

export type { DurablePair, LedgerLink, ExecutionIdentityRecord, DurableLink } from '@aimo/host-api';
import type { DurablePair, LedgerLink, ExecutionIdentityRecord, DurableLink } from '@aimo/host-api';
export type ReconciliationAction =
  | { kind: 'create_link_and_tracker'; executionId: string }
  | { kind: 'mark_linked'; executionId: string }
  | { kind: 'mark_orphaned'; side: 'ledger' | 'durable'; executionId: string; outcome: 'unknown'; unresolved: true }
  | { kind: 'synchronize_pair'; pair: DurablePair };
export interface ReconciliationPlan { admissionBlocked: boolean; actions: ReconciliationAction[] }

function validatePair(pair: DurablePair): void {
  if (!pair.pairId || !Number.isSafeInteger(pair.linkSeq) || pair.linkSeq < 0) throw new Error('Invalid Durable pair checkpoint.');
}

export function planReconciliation({ ledgerPair, durablePair, ledgerLinks, durableLinks }: {
  ledgerPair: DurablePair; durablePair: DurablePair;
  ledgerLinks: readonly LedgerLink[]; durableLinks: readonly DurableLink[];
}): ReconciliationPlan {
  validatePair(ledgerPair); validatePair(durablePair);
  const actions: ReconciliationAction[] = [];
  const ledger = new Map(ledgerLinks.map(link => [link.executionId, link]));
  const durable = new Map(durableLinks.map(link => [link.executionId, link]));
  for (const [executionId, link] of [...ledger].sort(([a], [b]) => a.localeCompare(b))) {
    const other = durable.get(executionId);
    if (link.executionExists === false) {
      if (link.linkState !== 'orphaned') actions.push({ kind: 'mark_orphaned', side: 'ledger', executionId, outcome: 'unknown', unresolved: true });
      if (other?.linkState === 'linked') actions.push({ kind: 'mark_orphaned', side: 'durable', executionId, outcome: 'unknown', unresolved: true });
    } else if (link.linkState === 'orphaned') {
      if (other?.linkState === 'linked') actions.push({ kind: 'mark_orphaned', side: 'durable', executionId, outcome: 'unknown', unresolved: true });
    } else if (other?.linkState === 'orphaned') {
      actions.push({ kind: 'mark_orphaned', side: 'ledger', executionId, outcome: 'unknown', unresolved: true });
    } else {
      if (!other) actions.push({ kind: 'create_link_and_tracker', executionId });
      if (link.linkState === 'pending') actions.push({ kind: 'mark_linked', executionId });
    }
  }
  for (const [executionId, link] of [...durable].sort(([a], [b]) => a.localeCompare(b))) {
    if (!ledger.has(executionId) && link.linkState !== 'orphaned') {
      actions.push({ kind: 'mark_orphaned', side: 'durable', executionId, outcome: 'unknown', unresolved: true });
    }
  }
  const admissionBlocked = actions.length > 0 || ledgerPair.pairId !== durablePair.pairId || ledgerPair.linkSeq !== durablePair.linkSeq;
  if (admissionBlocked) {
    const repairedLinks = new Set(actions.flatMap(action => 'executionId' in action && action.executionId ? [action.executionId] : [])).size;
    const pair = { pairId: ledgerPair.pairId, linkSeq: Math.max(ledgerPair.linkSeq, durablePair.linkSeq) + repairedLinks };
    validatePair(pair);
    actions.push({ kind: 'synchronize_pair', pair });
  }
  return { admissionBlocked, actions };
}

export type Outbox = 'dispatch_outbox' | 'notification_outbox';
export interface OutboxItem {
  id: string;
  executionId: string;
  payload: Json;
  createdAt: number;
  state: 'pending' | 'claimed' | 'acked';
  claimToken?: string;
  claimUntil?: number;
  ackedAt?: number;
}
export type OutboxClaim = OutboxItem & { claimToken: string; claimUntil: number };
type LedgerStore = Pick<Store, 'get' | 'put' | 'all' | 'transaction'> & Partial<Pick<Store, 'db'>>;

export class ExecutionIdentityLedger {
  private admissionBlocked = true;
  private readonly changeListeners = new Set<(executionId: string) => void>();

  subscribeChanges(listener: (executionId: string) => void): () => void {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  }

  private changed(executionId: string): void {
    for (const listener of this.changeListeners) listener(executionId);
  }

  constructor(private readonly store: LedgerStore, pairId: string, private readonly clock: () => number = Date.now) {
    if (store.db) installExecutionIdentitySchema(store.db);
    else for (const record of store.all<ExecutionIdentityRecord>('execution_identity')) store.put('execution_identity_by_id', record.executionId, record);
    validatePair({ pairId, linkSeq: 0 });
    store.transaction(() => {
      const pair = store.get<DurablePair>('durable_pair', 'pair');
      if (pair) {
        validatePair(pair);
      } else store.put('durable_pair', 'pair', { pairId, linkSeq: 0 });
    });
  }

  pair(): DurablePair { return this.store.get<DurablePair>('durable_pair', 'pair')!; }
  links(): ExecutionIdentityRecord[] { return this.store.all<ExecutionIdentityRecord>('execution_identity'); }
  get(identity: ExecutionIdentity | string): ExecutionIdentityRecord | undefined {
    return this.store.get<ExecutionIdentityRecord>('execution_identity', typeof identity === 'string' ? identity : identityKey(identity));
  }

  byExecutionId(executionId: string): ExecutionIdentityRecord | undefined {
    if (this.store.db) {
      const row = this.store.db.prepare('SELECT identity_key FROM host_execution_identity WHERE execution_id=?').get(executionId);
      return row ? this.get(String(row.identity_key)) : undefined;
    }
    const indexed = this.store.get<ExecutionIdentityRecord>('execution_identity_by_id', executionId);
    return indexed ? this.get(indexed.identityKey) : undefined;
  }

  reconcile(durablePair: DurablePair, durableLinks: readonly DurableLink[]): ReconciliationPlan {
    const restored: string[] = [];
    try {
      this.store.transaction(() => {
        for (const link of durableLinks) {
          if (this.byExecutionId(link.executionId)) continue;
          if (!link.identityKey || !link.commandDigest || !link.identity) {
            throw new Error('Durable-only execution lacks identity evidence; admission remains blocked.');
          }
          if (identityKey(link.identity) !== link.identityKey) throw new Error('Restored execution identity does not match its key.');
          const previous = this.get(link.identityKey);
          if (previous && (previous.executionId !== link.executionId || previous.commandDigest !== link.commandDigest)) {
            throw new Error('Restored execution identity conflicts with Durable evidence.');
          }
          const record: ExecutionIdentityRecord = { ...link, identityKey: link.identityKey, commandDigest: link.commandDigest,
            identity: link.identity, linkState: 'orphaned', createdAt: this.clock() };
          this.store.put('execution_identity', record.identityKey, record);
          this.store.put('execution_identity_by_id', record.executionId, record);
          restored.push(record.executionId);
        }
      });
    } catch (error) { this.admissionBlocked = true; throw error; }
    const ledgerLinks = this.links().map(link => ({ ...link, executionExists: this.store.get('execution', link.executionId) !== undefined }));
    const plan = planReconciliation({ ledgerPair: this.pair(), durablePair, ledgerLinks, durableLinks });
    this.admissionBlocked = plan.admissionBlocked;
    for (const executionId of restored) this.changed(executionId);
    return plan;
  }

  synchronizePair(pair: DurablePair): void {
    validatePair(pair);
    this.store.transaction(() => {
      const current = this.pair();
      if (!this.admissionBlocked || current.pairId !== pair.pairId || pair.linkSeq < current.linkSeq) {
        throw new CloudError(409, 'reconciliation_required', 'storage', 'Pair synchronization requires reconciliation and a monotonic ledger checkpoint.');
      }
      this.store.put('durable_pair', 'pair', pair);
    });
  }

  admit(identity: ExecutionIdentity, digest: string, createExecution: () => string): { executionId: string; status: 'new' | 'existing' } {
    const key = identityKey(identity);
    if (this.store['inTransaction' as keyof LedgerStore]) throw new Error('Admission must run in its own transaction; an enclosing transaction could commit a partial admission.');
    const admitted = this.store.transaction(() => {
      const existing = this.get(key);
      if (existing) {
        if (existing.commandDigest !== digest) throw new CloudError(409, 'identity_conflict', 'validation', 'The execution identity was already used for a different command.');
        if (existing.linkState === 'orphaned') throw new CloudError(409, 'execution_orphaned', 'storage', 'This execution identity was orphaned by a restore and cannot be replayed.');
        return { executionId: existing.executionId, status: 'existing' as const };
      }
      if (this.admissionBlocked) throw new CloudError(503, 'reconciliation_required', 'storage', 'Execution admission is blocked until Durable and ledger state agree.');
      const executionId = createExecution();
      if (typeof executionId !== 'string' || !executionId || this.byExecutionId(executionId) !== undefined
        || this.store.get('execution', executionId) === undefined) {
        throw new Error('createExecution must synchronously create a unique execution identifier.');
      }
      const record: ExecutionIdentityRecord = { identityKey: key, identity, executionId, commandDigest: digest, linkState: 'pending', createdAt: this.clock() };
      this.store.put('execution_identity', key, record);
      this.store.put('execution_identity_by_id', executionId, record);
      this.store.put('dispatch_outbox', executionId, { id: executionId, executionId, payload: { identityKey: key }, createdAt: record.createdAt, state: 'pending' } satisfies OutboxItem);
      return { executionId, status: 'new' as const };
    });
    if (admitted.status === 'new') this.changed(admitted.executionId);
    return admitted;
  }

  blockAdmission(): void { this.admissionBlocked = true; }
  get reconciliationRequired(): boolean { return this.admissionBlocked; }

  reserveLink(executionId: string): DurablePair {
    return this.store.transaction(() => {
      const record = this.requireLink(executionId);
      if (record.linkState === 'orphaned') throw new CloudError(409, 'execution_orphaned', 'storage', 'An orphaned execution cannot be linked.');
      if (record.linkSeq !== undefined) return { pairId: this.pair().pairId, linkSeq: record.linkSeq };
      const pair = this.pair();
      pair.linkSeq++;
      validatePair(pair);
      this.store.put('execution_identity', record.identityKey, { ...record, linkSeq: pair.linkSeq });
      this.store.put('durable_pair', 'pair', pair);
      return pair;
    });
  }

  markLinked(executionId: string): DurablePair {
    return this.store.transaction(() => {
      const record = this.requireLink(executionId);
      if (record.linkState === 'orphaned') throw new CloudError(409, 'execution_orphaned', 'storage', 'An orphaned execution cannot be linked again.');
      if (this.store.get('execution', executionId) === undefined) throw new CloudError(404, 'execution_unknown', 'storage', 'The ledger execution record is missing.');
      if (record.linkState === 'pending') {
        const pair = this.pair();
        if (record.linkSeq === undefined) pair.linkSeq++;
        validatePair(pair);
        this.store.put('execution_identity', record.identityKey, { ...record, linkState: 'linked' });
        this.store.put('durable_pair', 'pair', pair);
      }
      return this.pair();
    });
  }

  pendingLinks(olderThanMs: number, now = this.clock()): ExecutionIdentityRecord[] {
    if (!Number.isFinite(olderThanMs) || olderThanMs < 0 || !Number.isFinite(now)) throw new Error('Invalid pending-link age.');
    return this.links().filter(link => link.linkState === 'pending' && now - link.createdAt > olderThanMs);
  }

  markOrphaned(executionId: string): void {
    const changed = this.store.transaction(() => {
      const record = this.requireLink(executionId);
      if (record.linkState === 'orphaned') return;
      const pair = this.pair();
      pair.linkSeq++;
      validatePair(pair);
      this.store.put('execution_identity', record.identityKey, { ...record, linkState: 'orphaned' });
      this.store.put('durable_pair', 'pair', pair);
      this.admissionBlocked = true;
      return true;
    });
    if (changed) this.changed(executionId);
  }

  settle(executionId: string, settlementRevision: number, payload: Json, saveResult: () => void): OutboxItem {
    const existing = this.store.get<OutboxItem>('notification_outbox', `receipt:${executionId}:${settlementRevision}`);
    const notification = this.store.transaction(() => {
      saveResult();
      return this.enqueueNotification(executionId, settlementRevision, payload);
    });
    if (!existing) this.changed(executionId);
    return notification;
  }

  enqueueNotification(executionId: string, settlementRevision: number, payload: Json): OutboxItem {
    if (!Number.isSafeInteger(settlementRevision) || settlementRevision < 0) throw new Error('Invalid settlement revision.');
    canonicalJson(payload);
    return this.store.transaction(() => {
      this.requireLink(executionId);
      const id = `receipt:${executionId}:${settlementRevision}`;
      const existing = this.store.get<OutboxItem>('notification_outbox', id);
      if (existing) {
        if (!sameReceipt(existing.payload, payload)) throw new CloudError(409, 'notification_conflict', 'storage', 'The settlement revision already has another receipt.');
        return existing;
      }
      const item: OutboxItem = { id, executionId, payload, createdAt: this.clock(), state: 'pending' };
      this.store.put('notification_outbox', id, item);
      return item;
    });
  }

  async reconcileNotifications(receiptCommitted: (receiptId: string) => Promise<boolean>): Promise<void> {
    const linked = new Set(this.links().filter(link => link.linkState === 'linked').map(link => link.executionId));
    for (const item of this.store.all<OutboxItem>('notification_outbox')) {
      if (item.state !== 'acked' || !linked.has(item.executionId) || await receiptCommitted(item.id)) continue;
      this.store.transaction(() => {
        const current = this.store.get<OutboxItem>('notification_outbox', item.id);
        if (current?.state !== 'acked' || current.ackedAt !== item.ackedAt) return;
        this.store.put('notification_outbox', item.id, { id: current.id, executionId: current.executionId,
          payload: current.payload, createdAt: current.createdAt, state: 'pending' });
      });
    }
  }

  claim(outbox: Outbox, leaseMs: number, now = this.clock()): OutboxClaim | undefined {
    if (!Number.isFinite(leaseMs) || leaseMs <= 0 || !Number.isFinite(now) || !Number.isFinite(now + leaseMs)) throw new Error('Invalid outbox lease.');
    return this.store.transaction(() => {
      const dispatchable = outbox === 'dispatch_outbox' ? new Set(this.links()
        .filter(link => link.linkState !== 'orphaned' && this.store.get('execution', link.executionId) !== undefined)
        .map(link => link.executionId)) : undefined;
      const item = this.store.all<OutboxItem>(outbox).find(candidate => candidate.state !== 'acked'
        && (candidate.state === 'pending' || candidate.claimUntil! <= now)
        && (dispatchable === undefined || dispatchable.has(candidate.executionId)));
      if (!item) return undefined;
      const claimed: OutboxClaim = { ...item, state: 'claimed', claimToken: randomUUID(), claimUntil: now + leaseMs };
      this.store.put(outbox, item.id, claimed);
      return claimed;
    });
  }

  ack(outbox: Outbox, id: string, claimToken: string): boolean {
    return this.store.transaction(() => {
      const item = this.store.get<OutboxItem>(outbox, id);
      if (!item) return false;
      if (item.state === 'acked') return item.claimToken === claimToken;
      if (item.state !== 'claimed' || item.claimToken !== claimToken) return false;
      this.store.put(outbox, id, { ...item, state: 'acked', ackedAt: this.clock() });
      return true;
    });
  }

  private requireLink(executionId: string): ExecutionIdentityRecord {
    const record = this.byExecutionId(executionId);
    if (!record) throw new CloudError(404, 'execution_unknown', 'validation', 'The execution identity does not exist.');
    return record;
  }
}

/**
 * The identity-relevant part of a settlement receipt. Display fields added by later releases (paths, descriptions,
 * hints) must not make an already recorded settlement revision look like a different result.
 */
export function receiptCore(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const value = payload as Record<string, unknown>;
  const report = value.report && typeof value.report === 'object' ? value.report as Record<string, unknown> : undefined;
  const artifacts = Array.isArray(value.artifacts) ? value.artifacts.map(item => item && typeof item === 'object'
    ? { artifactId: (item as Record<string, unknown>).artifactId, version: (item as Record<string, unknown>).version } : item) : value.artifacts;
  const core: Record<string, unknown> = { receiptId: value.receiptId, outcome: value.outcome, artifacts, createdTargets: value.createdTargets,
    generation: value.generation, reportStatus: report?.status, reportSuccess: report?.success };
  return Object.fromEntries(Object.entries(core).filter(([, item]) => item !== undefined));
}

/** Fields a later release adds to a receipt (absent from the recorded one) are additive, not a different result. */
export function sameReceipt(recorded: unknown, next: unknown): boolean {
  const before = receiptCore(recorded), after = receiptCore(next);
  if (!before || typeof before !== 'object' || !after || typeof after !== 'object') return canonicalJson(before) === canonicalJson(after);
  const left = before as Record<string, unknown>, right = after as Record<string, unknown>;
  return Object.keys(left).every(key => canonicalJson(left[key]) === canonicalJson(right[key] ?? null) || (right[key] === undefined && left[key] === undefined));
}
