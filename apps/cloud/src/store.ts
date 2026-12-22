// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { ApiError, ProductEvent } from '@aimo/contracts';
import { holdExclusive, type ExclusiveLock } from './exclusive-lock.js';

const readOwner = (path: string): number | undefined => { try { return Number(readFileSync(path, 'utf8').trim()); } catch { return undefined; } };
/** An older release's owner, judged as it judged itself (a live PID), except that a file from before the last boot is stale. */
function legacyOwnerAlive(pid: number, writtenAt: number): boolean {
  try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; }
  try { const boot = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]); return !(boot > 0) || writtenAt >= boot; } catch { return true; }
}

export const now = (): string => new Date().toISOString();
export const id = (): string => randomUUID();
export const digest = (value: unknown): string => 'sha256:' + createHash('sha256').update(canonicalJson(value)).digest('hex');
export const bytesHash = (value: Uint8Array): string => 'sha256:' + createHash('sha256').update(value).digest('hex');
export class CloudError extends Error {
  readonly error: ApiError;
  constructor(readonly status: number, code: string, category: ApiError['category'], message: string, details?: ApiError['details'], retryPolicy: ApiError['retryPolicy'] = 'never') {
    super(message);
    this.error = { code, category, message, retryPolicy, traceId: id(), ...(details ? { details } : {}) };
  }
}
export function fail(status: number, code: string, category: ApiError['category'], message: string, details?: ApiError['details']): never { throw new CloudError(status, code, category, message, details); }
export function durableWrite(path: string, bytes: string | Uint8Array, exclusive = false): void {
  const fd = openSync(path, exclusive ? 'wx' : 'w', 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
}

const requiredDirectories = ['transcripts', 'artifacts', 'uploads', 'pi-config'];
type StorageIdentity = { dev: number; ino: number };
function storageIdentity(path: string, kind: 'file' | 'directory'): StorageIdentity {
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(path); } catch { return fail(503, 'storage_missing', 'storage', 'Required persistent storage file or directory is missing.'); }
  if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) fail(503, 'storage_invalid', 'storage', 'Persistent storage entry is not a regular ' + kind + '.');
  return { dev: Number(stat.dev), ino: Number(stat.ino) };
}
function sameStorageIdentity(left: StorageIdentity, right: StorageIdentity): boolean { return left.dev === right.dev && left.ino === right.ino; }
/** Agent project folders live beside the store; each is bounded by its own sandbox quota and may contain links. */
const PROJECT_FOLDERS = 'projects';
function volumeBytes(directory: string): number {
  const pending = [directory]; let bytes = 0; let entries = 0;
  while (pending.length) {
    const current = pending.pop()!;
    for (const name of readdirSync(current)) {
      if (current === directory && name === PROJECT_FOLDERS) continue;
      if (++entries > 200_000) fail(507, 'storage_capacity', 'storage', 'Persistent volume entry capacity reached.');
      const path = join(current, name); const stat = lstatSync(path);
      if (stat.isDirectory()) pending.push(path);
      else if (stat.isFile()) bytes += stat.size;
      else fail(503, 'storage_invalid', 'storage', 'Persistent storage contains an unsupported entry or link.');
      if (!Number.isSafeInteger(bytes)) fail(507, 'storage_capacity', 'storage', 'Persistent volume capacity cannot be measured safely.');
    }
  }
  return bytes;
}
/** Bytes in the artifact and upload folders; any non-file entry needs operator inspection. */
function artifactFolderBytes(directory: string): number {
  let bytes = 0;
  for (const folder of ['artifacts', 'uploads']) {
    const parent = join(directory, folder);
    for (const entry of readdirSync(parent)) {
      const stat = lstatSync(join(parent, entry));
      if (!stat.isFile()) fail(503, 'artifact_storage_invalid', 'storage', 'Unexpected artifact storage entry requires operator inspection.');
      bytes += stat.size;
    }
  }
  return bytes;
}
/** Exact re-measurement interval for byte totals that also change through writers outside this process's accounting. */
export const USAGE_RESCAN_MS = 30_000;
/** Share of a limit above which admission re-measures exactly instead of trusting the running total. */
export const USAGE_EXACT_RATIO = 0.9;
/**
 * A byte total measured by a full walk once, then kept current by the writers this process owns.
 * It is re-measured when older than USAGE_RESCAN_MS or when its optional cheap signature (e.g. folder
 * mtimes) changed without a noted write; callers re-measure exactly near their limit.
 */
export class ByteUsage {
  private bytes?: number; private measuredAt = 0; private seen?: string;
  constructor(private readonly measure: () => number, private readonly signature?: () => string) {}
  /** Applies a tracked write; the signature is re-read so this process's own write does not force a walk. */
  note(delta: number): void {
    if (this.bytes === undefined) return;
    this.bytes = Math.max(0, this.bytes + delta); this.seen = this.signature?.();
  }
  current(exact = false): number {
    const signature = this.signature?.();
    if (exact || this.bytes === undefined || signature !== this.seen || Date.now() - this.measuredAt >= USAGE_RESCAN_MS) {
      this.bytes = this.measure(); this.measuredAt = Date.now(); this.seen = signature;
    }
    return this.bytes;
  }
}

/** One process owns a SQLite volume. Events and product state commit together. */
export class Store {
  readonly db: DatabaseSync;
  readonly events = new EventEmitter();
  private inTransaction = false;
  private pending: ProductEvent[] = [];
  private readonly lock: ExclusiveLock;
  private readonly legacyLock: string;
  private closed = false;
  readonly databasePath: string;
  private readonly directoryIdentity: StorageIdentity;
  private readonly databaseIdentity: StorageIdentity;
  private readonly volumeId: string;
  /** Artifact and upload file bytes, shared by every Artifacts instance on this volume. */
  readonly artifactUsage = new ByteUsage(() => artifactFolderBytes(this.directory), () => ['artifacts', 'uploads'].map(folder => statSync(join(this.directory, folder), { bigint: true }).mtimeNs).join(':'));
  /** Volume bytes outside the database files; the database is stat-ed on every admission instead. */
  private readonly volumeUsage = new ByteUsage(() => volumeBytes(this.directory) - this.databaseBytes());
  constructor(readonly directory: string, initialize = false, readonly maxDatabaseBytes = 512 * 1024 * 1024, readonly retainedEvents = 20_000, readonly maxVolumeBytes = 4 * 1024 * 1024 * 1024) {
    for (const [name, limit] of Object.entries({ maxDatabaseBytes, retainedEvents, maxVolumeBytes })) if (!Number.isSafeInteger(limit) || limit < 1) throw new Error(name + ' must be a positive safe integer.');
    if (!existsSync(directory)) {
      if (!initialize) fail(503, 'storage_missing', 'storage', 'Persistent volume is missing. Explicit initialization is required.');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    this.databasePath = join(directory, 'aimo.sqlite');
    const marker = join(directory, 'initialized');
    const initialized = existsSync(marker);
    this.directoryIdentity = storageIdentity(directory, 'directory');
    if (initialized && !existsSync(this.databasePath)) fail(503, 'storage_missing', 'storage', 'Initialized database is missing; refusing to recreate it.');
    if (!initialized && !initialize) fail(503, 'storage_uninitialized', 'storage', 'Explicit initialization is required.');
    if (!initialized && existsSync(this.databasePath)) fail(503, 'storage_uninitialized', 'storage', 'Database exists without its initialization marker; refusing to adopt it.');
    if (initialized) {
      storageIdentity(marker, 'file'); storageIdentity(this.databasePath, 'file');
      if (readFileSync(marker, 'utf8').trim() !== 'aimo-cloud/v1') fail(503, 'storage_version_invalid', 'storage', 'Persistent storage marker is invalid or unsupported.');
      if (statSync(this.databasePath).size === 0) fail(503, 'storage_corrupt', 'storage', 'Initialized database is empty; refusing to recreate storage.');
      for (const child of requiredDirectories) storageIdentity(join(directory, child), 'directory');
    }
    // The volume's owner holds an operating-system lock for its lifetime; a crash or power loss leaves nothing to clear.
    const lock = holdExclusive(join(directory, 'owner-lock.sqlite'));
    if (!lock) fail(503, 'storage_owned', 'storage', 'Another cloud process owns this persistent volume.');
    this.lock = lock; this.legacyLock = join(directory, 'owner.lock');
    let opened: DatabaseSync | undefined;
    try {
      // Older releases know only the PID file. One they wrote and still run (this boot, process alive) keeps the volume
      // theirs; one a newer release wrote (the PID the lock recorded) or one from before the last boot is stale.
      if (existsSync(this.legacyLock)) {
        const pid = Number(readFileSync(this.legacyLock, 'utf8').trim());
        if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && pid !== lock.previousPid && legacyOwnerAlive(pid, statSync(this.legacyLock).mtimeMs / 1000)) fail(503, 'storage_owned', 'storage', 'Another cloud process owns this persistent volume.');
      }
      // Keep the PID file for older releases, so one started beside this process sees the volume owned.
      rmSync(this.legacyLock, { force: true });
      durableWrite(this.legacyLock, String(process.pid), true);
      this.db = opened = new DatabaseSync(this.databasePath);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
      if (this.db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') fail(503, 'storage_corrupt', 'storage', 'Database integrity check failed.');
      if (initialized) {
        for (const [table, expected] of [['records', 'bucket,id,data'], ['events', 'conversation_id,sequence,data']]) {
          const columns = this.db.prepare('PRAGMA table_info(' + table + ')').all().map(row => row.name).join(',');
          if (columns !== expected) fail(503, 'storage_schema_invalid', 'storage', 'Initialized database schema is missing or incompatible.');
        }
      } else this.db.exec('CREATE TABLE records (bucket TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(bucket,id)); CREATE TABLE events (conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(conversation_id,sequence));');
      // Additive and idempotent: per-project reads (byProject) no longer parse every project's records.
      this.db.exec("CREATE INDEX IF NOT EXISTS records_project ON records(bucket, json_extract(data,'$.projectId'))");
      this.db.exec("CREATE INDEX IF NOT EXISTS records_document_path ON records(json_extract(data,'$.location.deviceId'), json_extract(data,'$.location.path')) WHERE bucket='design_resource'");
      this.db.exec("CREATE INDEX IF NOT EXISTS records_live_document ON records(json_extract(data,'$.liveDocument.deviceId')) WHERE bucket='design_resource'");
      this.db.exec("CREATE INDEX IF NOT EXISTS records_document_device ON records(json_extract(data,'$.deviceId')) WHERE bucket='document_watch'");
      this.db.exec("CREATE INDEX IF NOT EXISTS records_execution_finished ON records(json_extract(data,'$.submit.projectId'), json_extract(data,'$.finishedAt')) WHERE bucket='execution'");
      const identityPath = join(directory, 'volume.id');
      const storedId = this.get<string>('storage_meta', 'volume_id');
      if (storedId !== undefined || existsSync(identityPath)) {
        storageIdentity(identityPath, 'file');
        if (typeof storedId !== 'string' || !/^[a-f0-9-]{36}$/.test(storedId) || readFileSync(identityPath, 'utf8').trim() !== storedId) fail(503, 'storage_identity_mismatch', 'storage', 'Database and persistent volume identities do not match.');
        this.volumeId = storedId;
      } else {
        // Upgrade coherent legacy v1 stores without deleting task/request identities.
        this.volumeId = id(); this.put('storage_meta', 'volume_id', this.volumeId);
        durableWrite(identityPath, this.volumeId + '\n', true);
      }
      if (!initialized) {
        for (const child of requiredDirectories) mkdirSync(join(directory, child), { recursive: true, mode: 0o700 });
        durableWrite(marker, 'aimo-cloud/v1\n', true);
      }
      this.databaseIdentity = storageIdentity(this.databasePath, 'file');
      const directoryFd = openSync(directory, 'r'); try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
    } catch (error) { opened?.close(); if (readOwner(this.legacyLock) === process.pid) rmSync(this.legacyLock, { force: true }); this.lock.release(); throw error; }
  }
  get<T>(bucket: string, key: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE bucket=? AND id=?').get(bucket, key);
    return row ? JSON.parse(row.data as string) as T : undefined;
  }
  require<T>(bucket: string, key: string): T {
    return this.get<T>(bucket, key) ?? fail(404, 'not_found', 'validation', 'Resource does not exist.');
  }
  all<T>(bucket: string): T[] {
    return this.db.prepare('SELECT data FROM records WHERE bucket=? ORDER BY rowid').all(bucket).map(row => JSON.parse(row.data as string) as T);
  }
  put(bucket: string, key: string, value: unknown): void {
    this.db.prepare('INSERT INTO records(bucket,id,data) VALUES(?,?,?) ON CONFLICT(bucket,id) DO UPDATE SET data=excluded.data').run(bucket, key, JSON.stringify(value));
  }
  delete(bucket: string, key: string): void { this.db.prepare('DELETE FROM records WHERE bucket=? AND id=?').run(bucket, key); }
  transaction<T>(work: () => T): T {
    if (this.inTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE'); this.inTransaction = true; this.pending = [];
    let result: T;
    try { result = work(); this.db.exec('COMMIT'); } catch (error) {
      this.pending = [];
      // SQLITE_FULL can already have rolled back the transaction itself.
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    finally { this.inTransaction = false; }
    const committed = this.pending; this.pending = [];
    for (const event of committed) this.events.emit(event.conversationId, event);
    return result;
  }
  cursor(conversationId: string): number { return this.get<number>('cursor', conversationId) ?? 0; }
  append(conversationId: string, type: ProductEvent['type'], payload: unknown, runId?: string, executionId?: string): ProductEvent {
    if (!this.inTransaction) return this.transaction(() => this.append(conversationId, type, payload, runId, executionId));
    const sequence = this.cursor(conversationId) + 1;
    const event = assertContract<ProductEvent>('ProductEvent', { schemaVersion: 'aimo/events/v1', eventId: id(), conversationId, sequence, type, occurredAt: now(), payload, ...(runId ? { runId } : {}), ...(executionId ? { executionId } : {}) });
    this.put('cursor', conversationId, sequence);
    this.db.prepare('INSERT INTO events VALUES(?,?,?)').run(conversationId, sequence, JSON.stringify(event));
    if (sequence > this.retainedEvents) this.db.prepare('DELETE FROM events WHERE conversation_id=? AND sequence<=?').run(conversationId, sequence - this.retainedEvents);
    this.pending.push(event);
    return event;
  }
  replay(conversationId: string, after: number): ProductEvent[] {
    const current = this.cursor(conversationId);
    if (after > current || after < Math.max(0, current - this.retainedEvents)) fail(409, 'resync_required', 'conflict', 'Restore the conversation snapshot before subscribing.');
    return this.db.prepare('SELECT data FROM events WHERE conversation_id=? AND sequence>? ORDER BY sequence').all(conversationId, after).map(row => JSON.parse(row.data as string) as ProductEvent);
  }
  admit(additionalBytes = 0): void {
    if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0) fail(400, 'storage_reservation_invalid', 'validation', 'Storage reservation must be a nonnegative safe integer.');
    if (!sameStorageIdentity(this.directoryIdentity, storageIdentity(this.directory, 'directory')) || !sameStorageIdentity(this.databaseIdentity, storageIdentity(this.databasePath, 'file'))) fail(503, 'storage_replaced', 'storage', 'Persistent storage identity changed while the service was running.');
    for (const child of requiredDirectories) storageIdentity(join(this.directory, child), 'directory');
    for (const file of ['initialized', 'volume.id']) storageIdentity(join(this.directory, file), 'file');
    if (readFileSync(join(this.directory, 'initialized'), 'utf8').trim() !== 'aimo-cloud/v1' || readFileSync(join(this.directory, 'volume.id'), 'utf8').trim() !== this.volumeId || this.get('storage_meta', 'volume_id') !== this.volumeId) fail(503, 'storage_identity_mismatch', 'storage', 'Persistent storage metadata no longer matches this database.');
    const size = this.databaseBytes();
    if (size >= this.maxDatabaseBytes) fail(507, 'storage_capacity', 'storage', 'Database capacity reached. Existing execution tracking remains available.');
    // The running total avoids a volume walk per write; near the limit the decision is always made on an exact walk.
    let used = this.volumeUsage.current() + size;
    if (used + additionalBytes >= this.maxVolumeBytes * USAGE_EXACT_RATIO) used = this.volumeUsage.current(true) + size;
    if (used + additionalBytes >= this.maxVolumeBytes) fail(507, 'storage_capacity', 'storage', 'Persistent volume admission capacity reached. Existing execution tracking remains available.');
  }
  /** Records artifact/upload file bytes this process wrote (+) or removed (-) so admission needs no folder walk. */
  noteArtifactBytes(delta: number): void { this.artifactUsage.note(delta); this.volumeUsage.note(delta); }
  private databaseBytes(): number {
    return [this.databasePath, this.databasePath + '-wal'].reduce((sum, path) => sum + (existsSync(path) ? statSync(path).size : 0), 0);
  }
  /** Records of one project, filtered inside SQLite through the project expression index. */
  byProject<T>(bucket: string, projectId: string): T[] {
    return this.db.prepare("SELECT data FROM records WHERE bucket=? AND json_extract(data,'$.projectId')=? ORDER BY rowid").all(bucket, projectId).map(row => JSON.parse(row.data as string) as T);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true; this.events.removeAllListeners(); this.db.close(); rmSync(this.legacyLock, { force: true }); this.lock.release();
  }
}
