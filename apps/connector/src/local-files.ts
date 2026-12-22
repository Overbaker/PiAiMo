// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants, existsSync, lstatSync, realpathSync, readdirSync, rmSync } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertContract, canonicalJson, parseJson } from '@aimo/contracts/executor';
import type { DeviceFileRef, ExecutionSubmit, LocalTransferDescriptor, LocalTransferGrant, LocalFilesPin } from '@aimo/contracts/executor';
import { ConnectorFailure } from './errors.js';
import { artifactTransferTimeoutMs } from './artifacts.js';
import { privateDirectory, protectOwner } from './security.js';
import type { Journal } from './journal.js';

type State = 'pending' | 'receiving' | 'publishing' | 'published' | 'registered' | 'failed' | 'revoked' | 'expired';
interface TransferRecord {
  transferId: string; principalId: string; projectId: string; deviceId: string; connectorInstanceId: string;
  origin: string; name: string; mediaType: string; size: number; contentHash: string; expiresAt: string;
  fileRef: DeviceFileRef; filename: string; temporary?: string; state: State; updatedAt: number;
}
interface FileLease { leaseId: string; payload?: LocalFilesPin; state: 'pinned' | 'released'; updatedAt: number }
export interface LocalFileStatus { transferId: string; state: State; fileRef?: DeviceFileRef }
export interface LocalFileOptions {
  directory: string; deviceId: string; connectorInstanceId: string; origin: string; enabled?: boolean;
  maxBytes?: number; quotaBytes?: number; maxConcurrent?: number; retentionMs?: number;
  register: (transferId: string, fileRef: DeviceFileRef) => Promise<DeviceFileRef>;
  now?: () => number;
}
export interface DeviceFilePort {
  resolve(ref: DeviceFileRef, submit: ExecutionSubmit): Promise<string>;
  pinInputs(submit: ExecutionSubmit): void;
  releaseInputs(executionId: string): void;
}
/** Only the adapter's input check before its Router send may construct this refusal. */
export class DeviceFileDispatchRefusal extends ConnectorFailure {}

const TYPES: Readonly<Record<string, readonly string[]>> = {
  '.gh': ['application/octet-stream'], '.ghx': ['application/octet-stream', 'application/xml', 'text/xml'],
  '.3dm': ['application/octet-stream'], '.pdf': ['application/pdf', 'application/octet-stream'],
  '.png': ['image/png'], '.jpg': ['image/jpeg'], '.jpeg': ['image/jpeg'], '.webp': ['image/webp'],
  '.txt': ['text/plain'], '.csv': ['text/csv', 'text/plain'], '.json': ['application/json', 'text/plain'],
  '.cs': ['text/plain', 'application/octet-stream'], '.py': ['text/plain', 'application/octet-stream'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'],
  '.pptx': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/octet-stream'],
};
const equalSecret = (left: string, right: string): boolean => {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
function safeStorage(path: string, file = false): void {
  const actual = realpathSync(path);
  const normalized = (value: string) => process.platform === 'win32' ? value.replaceAll('/', '\\').toLowerCase() : value;
  if (normalized(actual) !== normalized(resolve(path)) || lstatSync(path).isSymbolicLink() || (file && !lstatSync(path).isFile()))
    throw new ConnectorFailure('local_file_unsafe_storage', 'Local file storage cannot follow a symlink or reparse path.', 'storage');
  let parent = dirname(path);
  while (parent !== dirname(parent)) {
    if (lstatSync(parent).isSymbolicLink()) throw new ConnectorFailure('local_file_unsafe_storage', 'Local file storage cannot traverse a symlink or reparse path.', 'storage');
    parent = dirname(parent);
  }
}
async function diskIdentity(path: string, limit: number): Promise<{ contentHash: string; size: number }> {
  safeStorage(path, true);
  const hash = createHash('sha256'); let size = 0;
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new ConnectorFailure('local_file_integrity_mismatch', 'Persisted device input exceeds its immutable authorized byte count.', 'storage');
    for await (const chunk of handle.createReadStream()) {
      size += chunk.length;
      if (size > limit) throw new ConnectorFailure('local_file_integrity_mismatch', 'Persisted device input exceeds its immutable authorized byte count.', 'storage');
      hash.update(chunk);
    }
  }
  finally { await handle.close().catch(() => undefined); }
  safeStorage(path, true);
  return { contentHash: 'sha256:' + hash.digest('hex'), size };
}

/** File-only loopback prototype. Cloud controls grants; the listener cannot dispatch a Router command. */
export class LocalFileTransferService implements DeviceFilePort {
  readonly directory: string;
  readonly maxBytes: number;
  readonly db: DatabaseSync;
  private readonly grants = new Map<string, { grant: LocalTransferGrant; authorized: boolean }>();
  private readonly active = new Set<Promise<void>>();
  private readonly registrations = new Map<string, Promise<DeviceFileRef>>();
  private readonly aborted = new Set<string>();
  private server: Server | undefined;
  private advertised: LocalTransferDescriptor | undefined;
  private connected = false;
  private stopping = false;
  private closed = false;
  constructor(readonly options: LocalFileOptions) {
    if (new URL(options.origin).origin !== options.origin || new URL(options.origin).protocol !== 'https:')
      throw new ConnectorFailure('local_file_origin_invalid', 'Local file service requires the exact paired HTTPS origin.', 'auth');
    // Check before privateDirectory resolves the path, so a pre-existing junction is not accepted as a new root.
    let ancestor = resolve(options.directory);
    while (!existsSync(ancestor)) ancestor = dirname(ancestor);
    safeStorage(ancestor);
    this.directory = privateDirectory(resolve(options.directory)); safeStorage(this.directory);
    this.maxBytes = options.maxBytes ?? 128 * 1024 * 1024;
    const journalPath = join(this.directory, 'transfers.sqlite');
    if (!existsSync(journalPath) && readdirSync(this.directory).some(name => /^[0-9a-f-]{36}\.(?:gh|ghx|3dm|pdf|png|jpg|jpeg|webp|txt|csv|json|cs|py|docx|xlsx|pptx|partial)$/.test(name))) throw new ConnectorFailure('local_file_journal_missing', 'Managed device inputs exist without their durable transfer journal; retain them for recovery.', 'storage');
    for (const candidate of [journalPath, journalPath + '-wal', journalPath + '-shm']) if (existsSync(candidate)) safeStorage(candidate, true);
    this.db = new DatabaseSync(journalPath);
    try {
      protectOwner(journalPath);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
      this.db.exec('CREATE TABLE IF NOT EXISTS identity (device_id TEXT NOT NULL); CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, record TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pins (execution_id TEXT NOT NULL, file_id TEXT NOT NULL, PRIMARY KEY(execution_id,file_id)); CREATE TABLE IF NOT EXISTS local_file_leases (id TEXT PRIMARY KEY, record TEXT NOT NULL);');
      const identity = this.db.prepare('SELECT device_id FROM identity').get() as { device_id: string } | undefined;
      if (identity && identity.device_id !== options.deviceId) throw new ConnectorFailure('local_file_device_mismatch', 'Local file journal belongs to a different paired device.', 'auth');
      if (!identity) this.db.prepare('INSERT INTO identity VALUES (?)').run(options.deviceId);
      if (Object.values(this.db.prepare('PRAGMA quick_check').get() ?? {})[0] !== 'ok') throw new ConnectorFailure('local_file_journal_corrupt', 'Local file transfer journal is corrupt.', 'storage');
      for (const row of this.rows()) {
        // The published filename and file identity are durable before rename. Recovery never trusts a partial file.
        if (row.state === 'publishing' && existsSync(this.filePath(row.filename))) { row.state = 'published'; delete row.temporary; this.write(row); }
        else if (row.state === 'receiving' || row.state === 'publishing') { row.state = 'failed'; this.removeTemporary(row); this.write(row); }
      }
    } catch (error) { this.db.close(); throw error; }
  }
  private now(): number { return this.options.now?.() ?? Date.now(); }
  private rows(): TransferRecord[] { return (this.db.prepare('SELECT record FROM transfers').all() as { record: string }[]).map(row => parseJson<TransferRecord>(row.record)); }
  private row(id: string): TransferRecord | undefined { const row = this.db.prepare('SELECT record FROM transfers WHERE id=?').get(id) as { record: string } | undefined; return row ? parseJson<TransferRecord>(row.record) : undefined; }
  private write(row: TransferRecord): void { row.updatedAt = this.now(); this.db.prepare('INSERT INTO transfers VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(row.transferId, JSON.stringify(row)); }
  private filePath(name: string): string {
    if (!/^[0-9a-f-]{36}\.(?:gh|ghx|3dm|pdf|png|jpg|jpeg|webp|txt|csv|json|cs|py|docx|xlsx|pptx|partial)$/.test(name)) throw new ConnectorFailure('local_file_unsafe_storage', 'Invalid managed file identity.', 'storage');
    safeStorage(this.directory); const path = join(this.directory, name); if (existsSync(path)) safeStorage(path, true); return path;
  }
  private removeTemporary(row: TransferRecord): void { if (row.temporary) { rmSync(this.filePath(row.temporary), { force: true }); delete row.temporary; } }
  descriptor(): LocalTransferDescriptor | undefined { return this.advertised ? structuredClone(this.advertised) : undefined; }
  async start(): Promise<LocalTransferDescriptor | undefined> {
    if (!this.options.enabled) return undefined;
    if (this.advertised) return this.descriptor();
    if (this.stopping || this.closed) throw new ConnectorFailure('local_file_stopping', 'Local file service is stopping.', 'transport');
    const server = createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 600_000 }, (request, response) => {
      const task = this.handle(request, response).catch(error => {
        request.resume();
        if (!response.headersSent) this.reply(response, error instanceof ConnectorFailure && error.category === 'auth' ? 403 : 409, { code: error instanceof ConnectorFailure ? error.code : 'local_file_failed' });
        else response.destroy();
      }).finally(() => this.active.delete(task));
      this.active.add(task);
    });
    this.server = server; server.maxRequestsPerSocket = 8; server.keepAliveTimeout = 1000;
    await new Promise<void>((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', () => { server.off('error', no); yes(); }); });
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw new ConnectorFailure('local_file_binding_invalid', 'Local file listener must bind numeric loopback.', 'storage');
    this.advertised = assertContract<LocalTransferDescriptor>('LocalTransferDescriptor', { deviceId: this.options.deviceId, connectorInstanceId: this.options.connectorInstanceId, endpointUrl: `http://127.0.0.1:${address.port}`, maxBytes: this.maxBytes });
    return this.descriptor();
  }
  setConnected(connected: boolean): void {
    this.connected = connected;
    if (!connected) { for (const id of this.grants.keys()) this.aborted.add(id); this.grants.clear(); }
  }
  installGrant(value: LocalTransferGrant): void {
    const grant = assertContract<LocalTransferGrant>('LocalTransferGrant', value);
    if (!this.connected || !this.advertised || this.stopping) throw new ConnectorFailure('local_file_cloud_unavailable', 'Authenticated Cloud connection is required for a new transfer.', 'auth');
    if (grant.deviceId !== this.options.deviceId || grant.connectorInstanceId !== this.options.connectorInstanceId || grant.origin !== this.options.origin) throw new ConnectorFailure('local_file_grant_mismatch', 'Transfer grant is bound to another device, instance, or origin.', 'auth');
    if (Date.parse(grant.expiresAt) <= this.now() || Date.parse(grant.expiresAt) > this.now() + 600_000) throw new ConnectorFailure('local_file_grant_expired', 'Transfer grant is expired or outside the permitted horizon.', 'auth');
    if (grant.size > this.maxBytes || /[\\/\u0000-\u001f\u007f]/.test(grant.name) || !TYPES[extname(grant.name).toLowerCase()]?.includes(grant.mediaType)) throw new ConnectorFailure('local_file_type_or_size_unsupported', 'Transfer file type, name, or size is not supported.');
    if (this.grants.size >= 128 && !this.grants.has(grant.transferId)) throw new ConnectorFailure('local_file_grant_capacity', 'Too many pending local file grants.', 'busy');
    const priorGrant = this.grants.get(grant.transferId);
    const replay = !!priorGrant && canonicalJson(priorGrant.grant) === canonicalJson(grant);
    if (replay) return;
    let row = this.row(grant.transferId);
    if (row) {
      const bound = ['principalId', 'projectId', 'deviceId', 'origin', 'name', 'mediaType', 'size', 'contentHash'] as const;
      if (bound.some(key => row![key] !== grant[key]) || row.state === 'revoked') throw new ConnectorFailure('local_file_transfer_conflict', 'Transfer identity is bound to different or retired content.', 'auth');
      if (row.state === 'receiving') throw new ConnectorFailure('local_file_transfer_busy', 'Transfer is already receiving bytes.', 'busy');
      row.connectorInstanceId = grant.connectorInstanceId; row.expiresAt = grant.expiresAt;
      if (row.state === 'expired') row.state = 'pending';
      this.write(row);
    } else {
      if (this.rows().length >= 4096) throw new ConnectorFailure('local_file_journal_capacity', 'Local file journal capacity reached.', 'storage');
      const fileId = grant.transferId;
      row = { ...Object.fromEntries(['transferId', 'principalId', 'projectId', 'deviceId', 'connectorInstanceId', 'origin', 'name', 'mediaType', 'size', 'contentHash', 'expiresAt'].map(key => [key, grant[key as keyof LocalTransferGrant]])) as Omit<TransferRecord, 'fileRef' | 'filename' | 'state' | 'updatedAt'>,
        fileRef: { deviceId: grant.deviceId, fileId, version: 1, contentHash: grant.contentHash, size: grant.size }, filename: randomUUID() + extname(grant.name).toLowerCase(), state: 'pending', updatedAt: this.now() };
      this.write(row);
    }
    this.aborted.delete(grant.transferId); this.grants.set(grant.transferId, { grant: structuredClone(grant), authorized: false });
    this.cleanup();
  }
  authorize(transferId: string): void { const entry = this.grants.get(transferId); if (!entry || !this.connected || Date.parse(entry.grant.expiresAt) <= this.now()) throw new ConnectorFailure('local_file_grant_unavailable', 'Transfer grant is unavailable.', 'auth'); entry.authorized = true; }
  revoke(transferId: string): void { this.grants.delete(transferId); this.aborted.add(transferId); const row = this.row(transferId); if (row) { row.state = 'revoked'; this.write(row); } }
  status(transferId: string): LocalFileStatus { const row = this.row(transferId); if (!row) throw new ConnectorFailure('local_file_not_found', 'Transfer identity is unavailable.'); return { transferId, state: row.state, ...(row.state === 'registered' ? { fileRef: structuredClone(row.fileRef) } : {}) }; }
  private checkGrant(transferId: string, token: string, authorized = false): LocalTransferGrant {
    const entry = this.grants.get(transferId);
    if (!this.connected || this.stopping || this.aborted.has(transferId) || !entry || !equalSecret(entry.grant.uploadToken, token) || Date.parse(entry.grant.expiresAt) <= this.now() || authorized && !entry.authorized)
      throw new ConnectorFailure('local_file_unauthorized', 'A current Cloud-confirmed transfer capability is required.', 'auth');
    return entry.grant;
  }
  private reply(response: ServerResponse, status: number, body: unknown): void { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); response.end(JSON.stringify(body)); }
  private async verifyRetryBody(request: IncomingMessage, grant: LocalTransferGrant, token: string): Promise<void> {
    const hash = createHash('sha256'); let size = 0;
    request.setTimeout(artifactTransferTimeoutMs(grant.size), () => request.destroy());
    for await (const raw of request) {
      this.checkGrant(grant.transferId, token, true);
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw); size += chunk.length;
      if (size > grant.size) throw new ConnectorFailure('local_file_size_mismatch', 'Completion retry exceeds its exact authorized byte count.');
      hash.update(chunk);
    }
    this.checkGrant(grant.transferId, token, true);
    if (size !== grant.size || 'sha256:' + hash.digest('hex') !== grant.contentHash) throw new ConnectorFailure('local_file_integrity_mismatch', 'Completion retry changes the authorized immutable content.');
  }
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const descriptor = this.advertised;
    const countHeader = (name: string) => request.rawHeaders.filter((_entry, index, all) => index % 2 === 0 && all[index]!.toLowerCase() === name).length;
    if (!descriptor || request.headers.host !== new URL(descriptor.endpointUrl).host || countHeader('host') !== 1 || request.headers.origin !== this.options.origin || countHeader('origin') !== 1) throw new ConnectorFailure('local_file_origin_rejected', 'Local file request Host and Origin must match exactly.', 'auth');
    const route = /^\/v1\/transfers\/([A-Za-z0-9_-]{1,128})(\/proof|\/content)?$/.exec(request.url ?? '');
    if (!route) { this.reply(response, 404, { code: 'local_file_route_unavailable' }); return; }
    response.setHeader('Access-Control-Allow-Origin', this.options.origin); response.setHeader('Vary', 'Origin');
    if (request.method === 'OPTIONS') {
      const expected = route[2] === '/content' ? 'PUT' : 'GET';
      const headers = (request.headers['access-control-request-headers'] ?? '').toString().split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
      if (request.headers['access-control-request-method'] !== expected || !headers.includes('authorization') || headers.some(value => !['authorization', 'content-type'].includes(value))) throw new ConnectorFailure('local_file_preflight_rejected', 'Local file preflight is outside the supported file protocol.', 'auth');
      response.setHeader('Access-Control-Allow-Methods', expected); response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type'); response.setHeader('Access-Control-Max-Age', '0');
      // This header acknowledges browser-managed permission; it never replaces a Cloud grant.
      if (request.headers['access-control-request-private-network'] === 'true') response.setHeader('Access-Control-Allow-Private-Network', 'true');
      response.writeHead(204); response.end(); return;
    }
    if (countHeader('authorization') !== 1 || !request.headers.authorization?.startsWith('Bearer ')) throw new ConnectorFailure('local_file_unauthorized', 'Local file capability must be carried in an authorization header.', 'auth');
    const transferId = route[1]!; const token = request.headers.authorization.slice(7);
    const grant = this.checkGrant(transferId, token, route[2] === '/content');
    if (request.method === 'GET' && route[2] === '/proof') { this.reply(response, 200, { transferId, connectorInstanceId: this.options.connectorInstanceId, proof: createHmac('sha256', grant.challengeKey).update(JSON.stringify([transferId, grant.connectorInstanceId, grant.challengeNonce])).digest('hex') }); return; }
    if (request.method === 'GET' && !route[2]) { this.reply(response, 200, this.status(transferId)); return; }
    if (request.method !== 'PUT' || route[2] !== '/content' || request.headers['content-type'] !== 'application/octet-stream' || request.headers['content-encoding']) throw new ConnectorFailure('local_file_method_rejected', 'Only authenticated whole-file octet-stream upload is supported.');
    const declared = request.headers['content-length'];
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) !== grant.size)) throw new ConnectorFailure('local_file_size_mismatch', 'Upload declared byte count disagrees with its grant.');
    const row = this.row(transferId)!;
    if (row.state === 'registered') { await this.verifyRetryBody(request, grant, token); this.reply(response, 200, this.status(transferId)); return; }
    if (row.state === 'published') { await this.verifyRetryBody(request, grant, token); await this.register(row, token); this.reply(response, 200, this.status(transferId)); return; }
    if (row.state === 'receiving' || this.rows().filter(item => item.state === 'receiving').length >= (this.options.maxConcurrent ?? 2)) throw new ConnectorFailure('local_file_busy', 'Local file transfer concurrency is full.', 'busy');
    const used = this.rows().filter(item => ['receiving', 'publishing', 'published', 'registered'].includes(item.state)).reduce((sum, item) => sum + item.size, 0);
    if (used + row.size > (this.options.quotaBytes ?? 512 * 1024 * 1024)) throw new ConnectorFailure('local_file_quota', 'Local file storage quota is full.', 'storage');
    row.state = 'receiving'; row.temporary = randomUUID() + '.partial'; this.write(row);
    const temporary = this.filePath(row.temporary); const handle = await open(temporary, 'wx', 0o600); protectOwner(temporary);
    request.setTimeout(artifactTransferTimeoutMs(grant.size), () => request.destroy());
    try {
      const hash = createHash('sha256'); let size = 0;
      for await (const raw of request) {
        this.checkGrant(transferId, token, true);
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw); size += chunk.length;
        if (size > grant.size || size > this.maxBytes) throw new ConnectorFailure('local_file_size_mismatch', 'Upload exceeds its exact authorized byte count.');
        hash.update(chunk); await handle.writeFile(chunk);
      }
      this.checkGrant(transferId, token, true);
      if (size !== grant.size || 'sha256:' + hash.digest('hex') !== grant.contentHash) throw new ConnectorFailure('local_file_integrity_mismatch', 'Upload byte count or hash does not match its immutable grant.');
      await handle.sync(); await handle.close();
      this.checkGrant(transferId, token, true);
      safeStorage(temporary, true); const final = this.filePath(row.filename);
      if (existsSync(final)) throw new ConnectorFailure('local_file_publication_conflict', 'Immutable device input already has a filesystem entry.', 'storage');
      row.state = 'publishing'; this.write(row); await rename(temporary, final); protectOwner(final);
      this.checkGrant(transferId, token, true);
      if (process.platform !== 'win32') { const directory = await open(this.directory, 'r'); try { await directory.sync(); } finally { await directory.close(); } }
      delete row.temporary; row.state = 'published'; this.write(row);
      await this.register(row, token); this.reply(response, 200, this.status(transferId));
    } catch (error) {
      await handle.close().catch(() => undefined);
      const latest = this.row(transferId)!;
      if (!['published', 'registered'].includes(latest.state)) { this.removeTemporary(latest); if (latest.state !== 'revoked') latest.state = 'failed'; this.write(latest); }
      throw error;
    }
  }
  private async register(row: TransferRecord, token: string): Promise<DeviceFileRef> {
    const inFlight = this.registrations.get(row.transferId); if (inFlight) return inFlight;
    const task = (async () => {
      this.checkGrant(row.transferId, token, true);
      const identity = await diskIdentity(this.filePath(row.filename), row.size);
      if (identity.contentHash !== row.contentHash || identity.size !== row.size) throw new ConnectorFailure('local_file_integrity_mismatch', 'Persisted device input failed its integrity check.', 'storage');
      this.checkGrant(row.transferId, token, true);
      const registered = assertContract<DeviceFileRef>('DeviceFileRef', await this.options.register(row.transferId, structuredClone(row.fileRef)));
      this.checkGrant(row.transferId, token, true);
      if (canonicalJson(registered) !== canonicalJson(row.fileRef)) throw new ConnectorFailure('local_file_registration_mismatch', 'Cloud registration differs from the verified device identity.', 'auth');
      const latest = this.row(row.transferId)!; latest.state = 'registered'; this.write(latest); return structuredClone(registered);
    })().finally(() => this.registrations.delete(row.transferId));
    this.registrations.set(row.transferId, task); return task;
  }
  pinInputs(submit: ExecutionSubmit): void {
    for (const binding of submit.deviceFileBindings ?? []) {
      const row = this.lookup(binding.fileRef, submit.projectId);
      this.db.prepare('INSERT OR IGNORE INTO pins VALUES (?,?)').run(submit.executionId, row.fileRef.fileId);
      this.write(row);
    }
  }
  private lease(leaseId: string): FileLease | undefined { const row = this.db.prepare('SELECT record FROM local_file_leases WHERE id=?').get(leaseId) as { record: string } | undefined; return row ? parseJson<FileLease>(row.record) : undefined; }
  private writeLease(lease: FileLease): void { this.db.prepare('INSERT INTO local_file_leases VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record').run(lease.leaseId, JSON.stringify(lease)); }
  async pinFiles(value: LocalFilesPin, stillCurrent: () => boolean = () => true): Promise<void> {
    const payload = assertContract<LocalFilesPin>('LocalFilesPin', value);
    if (!this.connected || !stillCurrent() || payload.deviceId !== this.options.deviceId) throw new ConnectorFailure('local_file_lease_unauthorized', 'Task input retention requires the current authenticated Cloud and exact device.', 'auth');
    const prior = this.lease(payload.leaseId);
    if (prior?.state === 'released' || prior?.payload && canonicalJson(prior.payload) !== canonicalJson(payload)) throw new ConnectorFailure('local_file_lease_conflict', 'Task input lease is released or bound to another immutable input set.', 'auth');
    if (!prior && (this.db.prepare('SELECT COUNT(*) AS count FROM local_file_leases').get() as { count: number }).count >= 8192) throw new ConnectorFailure('local_file_lease_capacity', 'Task input retention journal capacity reached.', 'storage');
    const rows: TransferRecord[] = [];
    for (const ref of payload.fileRefs) {
      const row = this.lookup(ref, payload.projectId);
      if (row.principalId !== payload.principalId) throw new ConnectorFailure('local_file_lease_unauthorized', 'Task input belongs to another principal.', 'auth');
      const path = this.filePath(row.filename);
      if (!existsSync(path)) throw new ConnectorFailure('device_file_missing', 'Registered task input is missing.', 'storage');
      const identity = await diskIdentity(path, ref.size);
      if (identity.size !== ref.size || identity.contentHash !== ref.contentHash) throw new ConnectorFailure('device_file_integrity_mismatch', 'Registered task input bytes have changed.', 'storage');
      rows.push(row);
    }
    // A release can arrive while hashing. Its durable tombstone wins before any new pin is published.
    const settled = this.lease(payload.leaseId);
    if (!this.connected || !stillCurrent() || settled?.state === 'released' || settled?.payload && canonicalJson(settled.payload) !== canonicalJson(payload)) throw new ConnectorFailure('local_file_lease_conflict', 'Task input lease was released, changed, or the Cloud disconnected during verification.', 'auth');
    for (const row of rows) {
      this.lookup(row.fileRef, payload.projectId);
      this.write(row);
    }
    this.writeLease({ leaseId: payload.leaseId, payload: structuredClone(payload), state: 'pinned', updatedAt: this.now() });
  }
  releaseFiles(leaseId: string): void {
    assertContract('LocalFilesLeaseIdentity', { leaseId });
    const prior = this.lease(leaseId);
    if (!prior && (this.db.prepare('SELECT COUNT(*) AS count FROM local_file_leases').get() as { count: number }).count >= 8192) throw new ConnectorFailure('local_file_lease_capacity', 'Task input retention journal capacity reached.', 'storage');
    this.writeLease({ leaseId, ...(prior?.payload ? { payload: prior.payload } : {}), state: 'released', updatedAt: this.now() });
  }
  releaseInputs(executionId: string): void { this.db.prepare('DELETE FROM pins WHERE execution_id=?').run(executionId); }
  reconcilePins(journal: Journal): void {
    // Existing execution records, not a browser session or current feature flag, determine retention after restart.
    for (const row of journal.all()) {
      if (row.submit && (!['terminal', 'suppressed'].includes(row.snapshot.dispatchState) || row.snapshot.outcome === 'unknown')) {
        for (const binding of row.submit.deviceFileBindings ?? []) this.db.prepare('INSERT OR IGNORE INTO pins VALUES (?,?)').run(row.executionId, binding.fileRef.fileId);
      } else this.releaseInputs(row.executionId);
    }
  }
  private lookup(ref: DeviceFileRef, projectId: string): TransferRecord {
    assertContract('DeviceFileRef', ref);
    const row = this.rows().find(item => item.fileRef.fileId === ref.fileId);
    if (!row || row.state !== 'registered' || row.projectId !== projectId || ref.deviceId !== this.options.deviceId || canonicalJson(row.fileRef) !== canonicalJson(ref)) throw new ConnectorFailure('device_file_unavailable', 'Device input is unavailable or differs from its authorized project and immutable identity.', 'auth');
    return row;
  }
  async resolve(ref: DeviceFileRef, submit: ExecutionSubmit): Promise<string> {
    const row = this.lookup(ref, submit.projectId); this.pinInputs(submit);
    const path = this.filePath(row.filename);
    if (!existsSync(path)) throw new ConnectorFailure('device_file_missing', 'Registered device input is missing; select or synchronize the source again.', 'storage');
    const identity = await diskIdentity(path, ref.size);
    if (identity.contentHash !== ref.contentHash || identity.size !== ref.size) throw new ConnectorFailure('device_file_integrity_mismatch', 'Registered device input bytes have changed.', 'storage');
    this.write(row); return path;
  }
  cleanup(): void {
    const pinned = new Set((this.db.prepare('SELECT DISTINCT file_id FROM pins').all() as { file_id: string }[]).map(item => item.file_id));
    for (const entry of this.db.prepare('SELECT record FROM local_file_leases').all() as { record: string }[]) {
      const lease = parseJson<FileLease>(entry.record);
      if (lease.state === 'pinned') for (const ref of lease.payload?.fileRefs ?? []) pinned.add(ref.fileId);
    }
    for (const row of this.rows()) {
      if (pinned.has(row.fileRef.fileId) || row.state === 'receiving') continue;
      const expired = row.state === 'registered' ? row.updatedAt + (this.options.retentionMs ?? 7 * 24 * 60 * 60 * 1000) < this.now() : Date.parse(row.expiresAt) <= this.now();
      if (!expired) continue;
      this.removeTemporary(row); rmSync(this.filePath(row.filename), { force: true }); row.state = 'expired'; this.write(row); this.grants.delete(row.transferId);
    }
    const known = new Set(this.rows().flatMap(row => row.temporary ? [row.temporary] : []));
    for (const entry of readdirSync(this.directory)) if (/^[0-9a-f-]{36}\.partial$/.test(entry) && !known.has(entry)) rmSync(this.filePath(entry), { force: true });
  }
  stop(): void { this.stopping = true; this.setConnected(false); this.advertised = undefined; this.server?.close(); this.server?.closeIdleConnections(); }
  async close(): Promise<void> {
    if (this.closed) return;
    this.stop(); this.server?.closeAllConnections(); await Promise.allSettled([...this.active, ...this.registrations.values()]);
    this.db.close(); this.closed = true;
  }
}
