// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from 'node:sqlite';
import { existsSync, chmodSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { assertContract, canonicalJson } from '@aimo/contracts/executor';
import type { ExecutionSubmit, ExecutionSnapshot, ExecutionResult, UploadTicket, ArtifactRef, TransferClosure, DeviceFileRead } from '@aimo/contracts/executor';
import type { HostProcessObservation } from './host-process.js';
import { ConnectorFailure } from './errors.js';
import type { ConnectorDiagnostic } from './errors.js';

export interface RouterObservation { startedUtc: string | null; observedAt: string }
/** `deviceFileReads`: saved device files hashed when bound into the request (design-workflow 8.6). */
export interface PreparedRequest { managedOutputPath?: string; verb: 'Execute' | 'Sequence' | 'Compose'; request: Record<string, unknown>; frame?: Record<string, unknown>; routerObservation?: RouterObservation; hostProcess?: HostProcessObservation; deviceFileReads?: DeviceFileRead[] }
export interface DispatchResponse { value: Record<string, unknown>; frame?: Record<string, unknown> }
export interface JournalRecord {
  executionId: string;
  submit: ExecutionSubmit | null;
  receivedAt: string;
  snapshot: ExecutionSnapshot;
  prepared: PreparedRequest | null;
  raw: Record<string, unknown> | null;
  rawFrame?: Record<string, unknown>;
  lastQuery?: Record<string, unknown>;
  lastRouterObservation?: RouterObservation;
  result: ExecutionResult | null;
  acknowledgedRevision: number;
  transferClosed?: TransferClosure;
}
export interface UploadRecord { ticket?: UploadTicket; artifactRef?: ArtifactRef }

/** Never deletes execution identities. Capacity exhaustion rejects new admission. */
export class Journal {
  readonly db: DatabaseSync;
  /** Trace-addressable diagnostics kept; unsettled executions keep theirs beyond this bound. */
  diagnosticCapacity = 10_000;
  constructor(readonly filename: string, readonly identity: string, create = false, readonly capacity = 100_000) {
    if (!existsSync(filename) && !create) throw new ConnectorFailure('journal_missing', 'Initialized journal is missing; restore the original durable journal before accepting commands.', 'storage');
    this.db = new DatabaseSync(filename);
    try {
      chmodSync(filename, 0o600);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
      if (create) this.db.exec(`CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS executions (id TEXT PRIMARY KEY, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS uploads (execution_id TEXT NOT NULL, item_key TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(execution_id,item_key));`);
      const integrity = this.db.prepare('PRAGMA quick_check').get();
      if (!integrity || Object.values(integrity)[0] !== 'ok') throw new ConnectorFailure('journal_corrupt', 'Journal integrity check failed; new execution is disabled.', 'storage');
      const saved = this.db.prepare('SELECT value FROM metadata WHERE key=?').get('identity') as { value: string } | undefined;
      if (!saved && create) this.db.prepare('INSERT INTO metadata VALUES (?,?)').run('identity', identity);
      else if (saved?.value !== identity) throw new ConnectorFailure('journal_identity_mismatch', 'Journal belongs to a different pairing or device.', 'storage');
      // Added after the first journals shipped, so it is created on every open.
      this.db.exec(`CREATE TABLE IF NOT EXISTS captures (capture_id TEXT PRIMARY KEY, record TEXT NOT NULL, image_path TEXT,
          state TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          image_hash TEXT, image_size INTEGER NOT NULL DEFAULT 0, document_key TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS capture_uploads (capture_id TEXT PRIMARY KEY, upload_id TEXT NOT NULL, upload_status TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS capture_receipts (capture_id TEXT PRIMARY KEY, stored_at INTEGER NOT NULL,
          image_hash TEXT, document_key TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS execution_payloads (hash TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS unsettled_executions (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS diagnostics (trace_id TEXT PRIMARY KEY, execution_id TEXT, fingerprint TEXT NOT NULL, recorded_at TEXT NOT NULL, record TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS diagnostics_fingerprint ON diagnostics(execution_id, fingerprint);`);
      // One-time upgrade; normal heartbeat and reopen never parse historical results.
      if (!this.db.prepare('SELECT value FROM metadata WHERE key=?').get('unsettled_index_v1')) {
        this.transaction(() => {
          for (const entry of this.db.prepare('SELECT record FROM executions').iterate()) this.write(JSON.parse(String(entry.record)));
          this.db.prepare('INSERT INTO metadata VALUES (?,?)').run('unsettled_index_v1', '1');
        });
      }
    } catch (error) {
      // Construction failed, so callers have no Journal instance to close themselves.
      try { this.db.close(); } catch { /* Preserve the initialization failure. */ }
      throw error;
    }
  }
  close(): void { this.db.close(); }
  get(id: string): JournalRecord | null {
    const row = this.db.prepare('SELECT record FROM executions WHERE id=?').get(id) as { record: string } | undefined;
    return row ? this.decode(row.record) : null;
  }
  all(): JournalRecord[] {
    return (this.db.prepare('SELECT record FROM executions').all() as { record: string }[]).map(row => this.decode(row.record));
  }
  /** Resolves a public connector `traceId` to its protected local diagnostic record. */
  diagnostic(traceId: string): ConnectorDiagnostic | null {
    const row = this.db.prepare('SELECT record FROM diagnostics WHERE trace_id=?').get(traceId) as { record: string } | undefined;
    return row ? JSON.parse(row.record) as ConnectorDiagnostic : null;
  }
  recentDiagnostics(limit = 500): ConnectorDiagnostic[] {
    const count = Number.isSafeInteger(limit) ? Math.max(0, Math.min(500, limit)) : 500;
    return this.db.prepare('SELECT record FROM diagnostics ORDER BY recorded_at DESC, rowid DESC LIMIT ?').all(count)
      .map(row => JSON.parse(String(row.record)) as ConnectorDiagnostic);
  }
  /**
   * Persists a diagnostic and returns the `traceId` to publish. A repeat of an identical failure
   * of the same execution keeps its first, already published `traceId` and counts occurrences.
   * Joins the caller's transaction when called inside `update`.
   */
  saveDiagnostic(diagnostic: ConnectorDiagnostic): string {
    const fingerprint = createHash('sha256').update(canonicalJson([diagnostic.executionId ?? null, diagnostic.stage ?? null, diagnostic.cause, diagnostic.dispatched, diagnostic.code, diagnostic.summary])).digest('hex');
    const existing = this.db.prepare('SELECT trace_id, record FROM diagnostics WHERE execution_id IS ? AND fingerprint=?').get(diagnostic.executionId ?? null, fingerprint) as { trace_id: string; record: string } | undefined;
    if (existing) {
      const record = JSON.parse(existing.record) as ConnectorDiagnostic;
      record.occurrences = (record.occurrences ?? 1) + 1; record.lastRecordedAt = diagnostic.recordedAt;
      this.db.prepare('UPDATE diagnostics SET record=? WHERE trace_id=?').run(JSON.stringify(record), existing.trace_id);
      return existing.trace_id;
    }
    this.db.prepare('INSERT INTO diagnostics VALUES (?,?,?,?,?)').run(diagnostic.traceId, diagnostic.executionId ?? null, fingerprint, diagnostic.recordedAt, JSON.stringify(diagnostic));
    this.pruneDiagnostics();
    return diagnostic.traceId;
  }
  /** Oldest first, and never a record of an execution that is still unsettled. */
  private pruneDiagnostics(): void {
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM diagnostics').get() as { count: number };
    if (count <= this.diagnosticCapacity) return;
    const protectedIds = new Set(this.unsettled().map(row => row.executionId));
    let excess = count - this.diagnosticCapacity;
    const remove = this.db.prepare('DELETE FROM diagnostics WHERE trace_id=?');
    for (const row of this.db.prepare('SELECT trace_id, execution_id FROM diagnostics ORDER BY recorded_at, rowid').all() as { trace_id: string; execution_id: string | null }[]) {
      if (excess <= 0) break;
      if (row.execution_id && protectedIds.has(row.execution_id)) continue;
      remove.run(row.trace_id); excess--;
    }
  }
  unsettledCount(): number { return Number(this.db.prepare('SELECT COUNT(*) AS n FROM unsettled_executions').get()!.n); }
  unsettledSnapshots(limit = 1024): ExecutionSnapshot[] {
    return this.db.prepare('SELECT snapshot FROM unsettled_executions ORDER BY rowid LIMIT ?').all(Math.max(0, Math.min(1024, limit))).map(row => JSON.parse(String(row.snapshot)));
  }
  unsettled(): JournalRecord[] {
    return this.db.prepare('SELECT executions.record FROM unsettled_executions JOIN executions USING(id)').all().map(row => this.decode(String(row.record)));
  }
  private decode(record: string): JournalRecord {
    const row = JSON.parse(record);
    for (const key of ['raw', 'rawFrame', 'lastQuery']) {
      const pointer = row.payloadHashes?.[key];
      if (!pointer) continue;
      const payload = this.db.prepare('SELECT body FROM execution_payloads WHERE hash=?').get(pointer);
      if (!payload || createHash('sha256').update(String(payload.body)).digest('hex') !== pointer) throw new ConnectorFailure('journal_corrupt', 'Recovery payload is missing or corrupt.', 'storage');
      row[key] = JSON.parse(String(payload.body));
    }
    delete row.payloadHashes;
    return row;
  }
  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private write(row: JournalRecord): void {
    assertContract('ExecutionSnapshot', row.snapshot);
    if (row.result) assertContract('ExecutionResult', row.result);
    const stored: Record<string, unknown> = { ...row };
    const hashes: Record<string, string> = {};
    for (const key of ['raw', 'rawFrame', 'lastQuery'] as const) {
      const body = JSON.stringify(row[key]);
      if (!body || body.length < 65_536) continue;
      const hash = createHash('sha256').update(body).digest('hex');
      this.db.prepare('INSERT OR IGNORE INTO execution_payloads VALUES (?,?)').run(hash, body);
      hashes[key] = hash; delete stored[key];
    }
    if (Object.keys(hashes).length) stored.payloadHashes = hashes;
    this.db.prepare('INSERT INTO executions VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(row.executionId, JSON.stringify(stored));
    if (!row.transferClosed && (!row.result || row.acknowledgedRevision < row.snapshot.revision || row.snapshot.resultCompleteness !== 'complete'))
      this.db.prepare('INSERT INTO unsettled_executions VALUES (?,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot').run(row.executionId, JSON.stringify(row.snapshot));
    else this.db.prepare('DELETE FROM unsettled_executions WHERE id=?').run(row.executionId);
  }
  private ensureCapacity(): void {
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM executions').get() as { count: number };
    if (count >= this.capacity) throw new ConnectorFailure('journal_capacity', 'Journal capacity reached; restore capacity without deleting execution identities.', 'storage');
  }
  reserve(submit: ExecutionSubmit): { row: JournalRecord; fresh: boolean } {
    return this.transaction(() => {
      const existing = this.get(submit.executionId);
      if (existing?.submit && existing.submit.requestDigest !== submit.requestDigest) throw new ConnectorFailure('request_conflict', 'Execution identity is already bound to another immutable request.', 'conflict');
      if (existing) {
        if (!existing.submit) {
          existing.submit = submit; existing.snapshot.routerRunId = randomUUID();
          if (existing.result) existing.result.snapshot = structuredClone(existing.snapshot);
          this.write(existing);
        }
        return { row: existing, fresh: false };
      }
      this.ensureCapacity();
      const row: JournalRecord = {
        executionId: submit.executionId, submit, receivedAt: new Date().toISOString(), prepared: null, raw: null, result: null, acknowledgedRevision: 0,
        snapshot: { executionId: submit.executionId, routerRunId: randomUUID(), revision: 1, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] },
      };
      this.write(row);
      return { row, fresh: true };
    });
  }
  update(id: string, action: (row: JournalRecord) => void): JournalRecord {
    return this.transaction(() => {
      const row = this.get(id);
      if (!row) throw new ConnectorFailure('execution_not_found', 'No local execution identity is recorded.', 'conflict');
      // A late publication/recovery callback cannot overwrite an explicitly closed transfer.
      if (row.transferClosed) return row;
      action(row);
      row.snapshot.revision++;
      if (row.result) row.result.snapshot = structuredClone(row.snapshot);
      this.write(row);
      return row;
    });
  }
  /** The request and intent commit together immediately before the only permitted Router send. */
  beginDispatch(id: string, prepared: PreparedRequest, now: number): boolean {
    return this.transaction(() => {
      const row = this.get(id)!;
      if (row.snapshot.dispatchState !== 'pending' || row.snapshot.cancelState !== 'none') return false;
      if (!row.submit || Date.parse(row.submit.deadlineUtc) <= now) return false;
      row.prepared = prepared;
      row.snapshot.dispatchState = 'dispatch_intent';
      row.snapshot.revision++;
      this.write(row);
      return true;
    });
  }
  cancel(id: string): JournalRecord {
    return this.transaction(() => {
      let row = this.get(id);
      if (!row) {
        this.ensureCapacity();
        row = { executionId: id, submit: null, receivedAt: new Date().toISOString(), prepared: null, raw: null, result: null, acknowledgedRevision: 0,
          snapshot: { executionId: id, revision: 1, dispatchState: 'suppressed', cancelState: 'acknowledged', outcome: 'cancelled', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] } };
      } else {
        if (row.transferClosed) return row;
        row.snapshot.cancelState = 'requested';
        row.snapshot.revision++;
        if (row.snapshot.dispatchState === 'pending' || row.snapshot.dispatchState === 'suppressed') {
          Object.assign(row.snapshot, { dispatchState: 'suppressed', cancelState: 'acknowledged', outcome: 'cancelled', resultCompleteness: 'complete' });
        }
      }
      if (row.snapshot.dispatchState === 'suppressed') row.result = { snapshot: structuredClone(row.snapshot), report: null, sourceEvidence: 'not_dispatched' };
      else if (row.result) row.result.snapshot = structuredClone(row.snapshot);
      this.write(row);
      return row;
    });
  }
  acknowledge(id: string, revision: number, transferClosed?: TransferClosure): void {
    this.transaction(() => {
      const row = this.get(id);
      if (!row?.result || revision > row.snapshot.revision) throw new ConnectorFailure('result_ack_conflict', 'Result confirmation does not match a recorded revision.', 'conflict');
      if (transferClosed) {
        assertContract('TransferClosure', transferClosed);
        const completedAfterCloudRevision = row.snapshot.resultCompleteness === 'complete' && revision < row.snapshot.revision;
        if (row.snapshot.outcome === 'unknown' || !(row.snapshot.resultCompleteness === 'incomplete' || completedAfterCloudRevision) || !['terminal','suppressed'].includes(row.snapshot.dispatchState)) throw new ConnectorFailure('transfer_closure_conflict', 'Only a known terminal incomplete result, or a completed result newer than the Cloud receipt, can close transfer recovery.', 'conflict');
        if (row.transferClosed && canonicalJson(row.transferClosed) !== canonicalJson(transferClosed)) throw new ConnectorFailure('transfer_closure_conflict', 'The original transfer closure is immutable.', 'conflict');
        row.transferClosed ??= structuredClone(transferClosed);
      }
      row.acknowledgedRevision = Math.max(row.acknowledgedRevision, revision);
      this.write(row);
    });
  }
  getUpload(id: string, key: string): UploadRecord {
    const row = this.db.prepare('SELECT record FROM uploads WHERE execution_id=? AND item_key=?').get(id, key) as { record: string } | undefined;
    return row ? JSON.parse(row.record) as UploadRecord : {};
  }
  saveUpload(id: string, key: string, record: UploadRecord): void {
    if (this.get(id)?.transferClosed) return;
    this.db.prepare('INSERT INTO uploads VALUES (?,?,?) ON CONFLICT(execution_id,item_key) DO UPDATE SET record=excluded.record').run(id, key, JSON.stringify(record));
  }
}
