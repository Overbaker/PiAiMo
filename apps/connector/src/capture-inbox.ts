// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Host capture pipe and spool wire contract (host-send-capture D6).
 * The current user's AimoPipe_Capture_<userScope> accepts one UTF-8 JSON line
 * terminated by LF (no BOM); the entire frame, including LF, is at most 12 MiB.
 * CaptureFrame.record is a v2 ViewCaptureRecord with captureId, without imageRef;
 * imagePngBase64 is optional (Image=No), otherwise the PNG bytes encoded as base64.
 * The pipe replies with one CaptureFrameReply JSON line after enqueueing/sending.
 * When the connector is absent, write the identical frame to the owner-private
 * %LOCALAPPDATA%\AiMo\capture-spool\<captureId>.json (at most 20 files).
 * Publish complete files atomically; the connector absorbs each before deleting
 * it. captureId is the idempotency key. Neither the frame nor PNG belongs in the
 * host document. Cloud DeviceEnvelope payloads are separate from this local frame.
 * The matching C# DTO is AiMo.Common/Capture/CaptureFrame.cs; record fixtures live
 * in packages/contracts/fixtures/view-capture/.
 */
import type { ViewCaptureRecord } from '@aimo/contracts/executor';

export type HostCaptureRecord = Omit<ViewCaptureRecord, 'schemaVersion' | 'imageRef' | 'captureId'> & {
  schemaVersion: 'aimo/view-capture/v2';
  captureId: string;
  imageRef?: never;
};

export type CaptureFrame = {
  kind: 'capture.push';
  record: HostCaptureRecord;
  imagePngBase64?: string;
};

export type CaptureFrameReply =
  | { ok: true; captureId: string; state: 'queued' | 'sent' }
  | { ok: false; code: 'connector_unpaired' | 'frame_too_large' | 'record_invalid'; detail?: string };


import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { userInfo } from 'node:os';
import { assertContract, canonicalJson, ContractValidationError } from '@aimo/contracts/executor';
import type { CapturePush, CaptureUploadRequired, DeviceEnvelope } from '@aimo/contracts/executor';
import { Journal } from './journal.js';
import { privateDirectory, secureUrl } from './security.js';

export const CAPTURE_FRAME_LIMIT = 12 * 1024 * 1024;
const CHANNEL_LIMIT = 4 * 1024 * 1024;
// Budget the complete envelope, including the maximum permitted protocol IDs.
export function captureEnvelopeBytes(payload: CapturePush): number {
  return Buffer.byteLength(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'capture.push', payload,
    commandId: 'x'.repeat(128), connectionEpoch: 'x'.repeat(128), sentAt: '2026-01-01T00:00:00.000Z' }));
}
const INLINE_LIMIT = 2.5 * 1024 * 1024;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type CaptureRow = { capture_id: string; record: string; image_path: string | null; state: string;
  created_at: number; attempts: number; image_hash: string | null; image_size: number; document_key: string; upload_id?: string; upload_status?: string };
type Sender = (payload: CapturePush) => void;
export interface CaptureInboxOptions {
  journal: Journal; deviceId: string; cloudUrl: string; directory?: string; spool?: string;
  diagnostic?: (code: string) => void; now?: () => number; fetch?: typeof fetch;
  maxCount?: number; maxBytes?: number;
}
export function capturePipeName(userName = userInfo().username): string {
  return 'AimoPipe_Capture_' + createHash('md5').update(userName).digest('hex').slice(0, 8);
}

/** Single-line diagnostics are bounded on both the wire and the local log. */
function captureDetail(detail: string): string {
  return detail.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 300).replace(/[\uD800-\uDBFF]$/u, '');
}

export function capturePipeDiagnostics(input: Readable, diagnostic?: (code: string) => void): ReturnType<typeof createInterface> {
  const lines = createInterface({ input });
  // Windows PowerShell can emit startup CLIXML progress on stderr even when the pipe works.
  // readline preserves real error markers split across data chunks.
  lines.on('line', line => { if (line.includes('capture_pipe_')) diagnostic?.('capture_pipe_failed ' + captureDetail(line)); });
  return lines;
}

/** Durable admission is synchronous: the pipe ACK never waits for a network round trip. */
export class CaptureInbox {
  private sender?: Sender;
  private maxMessageBytes = CHANNEL_LIMIT;
  private closed = false;
  private bridge?: ChildProcessWithoutNullStreams;
  private timer?: ReturnType<typeof setInterval>;
  private readonly inFlight = new Map<string, number>();
  private readonly firstSent = new Map<string, number>();
  private readonly uploads = new Set<Promise<void>>();
  private readonly uploading = new Set<string>();
  private readonly directory: string;
  private readonly now: () => number;
  private generation = 0;
  constructor(readonly options: CaptureInboxOptions) {
    this.directory = privateDirectory(options.directory ?? join(dirname(options.journal.filename), 'captures'));
    this.now = options.now ?? Date.now;
    this.prune();
    // A crash between publishing bytes and committing a row can leave an orphan.
    const live = new Set(this.rows().map(row => row.image_path));
    for (const name of readdirSync(this.directory)) if (/^[0-9a-f-]+\.png$/i.test(name) && !live.has(join(this.directory, name))) rmSync(join(this.directory, name));
  }
  private rows(): CaptureRow[] { return this.options.journal.db.prepare('SELECT captures.*, upload_id, upload_status FROM captures LEFT JOIN capture_uploads USING(capture_id) ORDER BY created_at, captures.rowid').all() as unknown as CaptureRow[]; }
  private row(id: string): CaptureRow | undefined { return this.options.journal.db.prepare('SELECT captures.*, upload_id, upload_status FROM captures LEFT JOIN capture_uploads USING(capture_id) WHERE capture_id=?').get(id) as unknown as CaptureRow | undefined; }
  private remove(row: CaptureRow): void {
    if (row.image_path) rmSync(row.image_path, { force: true });
    this.options.journal.db.prepare('DELETE FROM captures WHERE capture_id=?').run(row.capture_id);
    this.options.journal.db.prepare('DELETE FROM capture_uploads WHERE capture_id=?').run(row.capture_id);
    this.inFlight.delete(row.capture_id);
    this.firstSent.delete(row.capture_id);
  }
  prune(): void {
    for (const row of this.rows()) if (row.created_at < this.now() - MAX_AGE) { this.remove(row); this.options.diagnostic?.('capture_expired'); }
    this.options.journal.db.prepare('DELETE FROM capture_receipts WHERE stored_at<?').run(this.now() - MAX_AGE);
  }
  private reject(code: Extract<CaptureFrameReply, { ok: false }>['code'], reason: string): CaptureFrameReply {
    const detail = captureDetail(reason);
    this.options.diagnostic?.(`capture_rejected ${code} ${detail}`);
    return { ok: false, code, detail };
  }
  admit(text: string): CaptureFrameReply {
    if (!this.options.deviceId) return this.reject('connector_unpaired', 'paired device identity is missing');
    if (Buffer.byteLength(text) > CAPTURE_FRAME_LIMIT) return this.reject('frame_too_large', 'capture frame exceeds 12 MiB');
    try {
      const frame = JSON.parse(text) as CaptureFrame;
      if (frame.kind !== 'capture.push' || !frame.record || frame.record.schemaVersion !== 'aimo/view-capture/v2' ||
          !uuid.test(frame.record.captureId) || 'imageRef' in frame.record ||
          Object.keys(frame).some(key => !['kind', 'record', 'imagePngBase64'].includes(key)))
        throw Error('expected capture.push, v2 record, UUID captureId, no imageRef or unknown frame fields');
      // Check the wire budget before canonical contract validation's own 4 MiB JSON cap.
      // Only this paired Connector supplies the device identity.
      const supplied = { ...frame.record, document: { ...frame.record.document, deviceId: this.options.deviceId } };
      const minimum: CapturePush = { captureId: supplied.captureId, record: supplied,
        ...(frame.imagePngBase64 !== undefined ? { image: { sha256: 'sha256:' + '0'.repeat(64), size: 8388608, uploadId: 'x'.repeat(128) } } : {}) };
      if (captureEnvelopeBytes(minimum) > this.maxMessageBytes) {
        this.options.diagnostic?.('capture_envelope_too_large'); return this.reject('frame_too_large', 'capture envelope exceeds channel byte limit');
      }
      const record = assertContract<HostCaptureRecord>('ViewCaptureRecord', supplied);
      const id = record.captureId;
      const prior = this.row(id);
      if (prior?.state === 'quarantined') return this.reject('frame_too_large', 'capture was quarantined after exceeding channel byte limit');
      if (prior) return { ok: true, captureId: id, state: 'queued' };
      if (this.options.journal.db.prepare('SELECT capture_id FROM capture_receipts WHERE capture_id=?').get(id)) return { ok: true, captureId: id, state: 'sent' };
      let bytes: Buffer | undefined;
      if (frame.imagePngBase64 !== undefined) {
        if (typeof frame.imagePngBase64 !== 'string') throw Error('/imagePngBase64 must be string');
        bytes = Buffer.from(frame.imagePngBase64, 'base64');
        if (bytes.toString('base64') !== frame.imagePngBase64 || bytes.length > 8 * 1024 * 1024 ||
            !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
          throw Error('/imagePngBase64 must encode a PNG of at most 8 MiB');
      }
      const hash = bytes ? 'sha256:' + createHash('sha256').update(bytes).digest('hex') : null;
      const document = canonicalJson(record.document);
      this.prune();
      if (hash) {
        const duplicate = this.options.journal.db.prepare(`SELECT capture_id, 'queued' AS state FROM captures WHERE state!='quarantined' AND document_key=? AND image_hash=? AND created_at>=?
          UNION ALL SELECT capture_id, 'sent' AS state FROM capture_receipts WHERE document_key=? AND image_hash=? AND stored_at>=? LIMIT 1`)
          .get(document, hash, this.now() - 60_000, document, hash, this.now() - 60_000) as { capture_id: string; state: 'queued' | 'sent' } | undefined;
        if (duplicate) return { ok: true, captureId: duplicate.capture_id, state: duplicate.state };
      }
      const rows = this.rows().filter(row => row.state !== 'quarantined');
      if (rows.length >= (this.options.maxCount ?? 200) || rows.reduce((sum, row) => sum + row.image_size + Buffer.byteLength(row.record), 0) +
          (bytes?.length ?? 0) + Buffer.byteLength(JSON.stringify(record)) > (this.options.maxBytes ?? 500 * 1024 * 1024)) {
        this.options.diagnostic?.('capture_outbox_full'); return this.reject('frame_too_large', 'capture outbox count or byte limit reached');
      }
      const path = bytes ? join(this.directory, id + '.png') : null;
      if (path) writeFileSync(path, bytes!, { flag: 'wx', mode: 0o600, flush: true }); // inherits the protected directory DACL
      try {
        this.options.journal.db.prepare('INSERT INTO captures VALUES (?,?,?,?,?,?,?,?,?)')
          .run(id, JSON.stringify(record), path, 'queued', this.now(), 0, hash, bytes?.length ?? 0, document);
      } catch (error) { if (path) rmSync(path, { force: true }); throw error; }
      // Defer delivery until after the admission ACK; failures retain the durable row.
      queueMicrotask(() => this.flush());
      return { ok: true, captureId: id, state: 'queued' };
    } catch (error) {
      const detail = error instanceof ContractValidationError && error.issues.length > 0 ? error.issues.join('; ')
        : error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      return this.reject('record_invalid', detail);
    }
  }
  absorbSpool(): void {
    const spool = this.options.spool ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'AiMo', 'capture-spool') : undefined);
    if (!spool || !existsSync(spool)) return;
    privateDirectory(spool);
    for (const name of readdirSync(spool).filter(name => name.endsWith('.json')).sort()) {
      const path = join(spool, name); const stat = lstatSync(path);
      if (!uuid.test(name.slice(0, -5)) || !stat.isFile() || stat.isSymbolicLink() || stat.size > CAPTURE_FRAME_LIMIT) { this.options.diagnostic?.('capture_spool_invalid'); continue; }
      if (stat.mtimeMs < this.now() - MAX_AGE) { rmSync(path); this.options.diagnostic?.('capture_expired'); continue; }
      if (this.admit(readFileSync(path, 'utf8')).ok) rmSync(path);
    }
  }
  connect(accepts: boolean, sender: Sender, maxMessageBytes = CHANNEL_LIMIT): void {
    this.maxMessageBytes = maxMessageBytes;
    this.generation++; this.inFlight.clear(); this.sender = accepts ? sender : undefined;
    if (!accepts) this.options.diagnostic?.('capture_cloud_unsupported');
    else { this.options.journal.db.prepare("UPDATE captures SET state='queued' WHERE state!='quarantined'").run(); this.flush(); }
  }
  disconnect(): void { this.generation++; this.sender = undefined; this.inFlight.clear(); }
  private payload(row: CaptureRow, uploadId = row.upload_status === 'received' ? row.upload_id : undefined): CapturePush {
    const payload: CapturePush = { captureId: row.capture_id, record: JSON.parse(row.record), ...(row.image_path ? { image: {
      sha256: row.image_hash!, size: row.image_size, ...(uploadId ? { uploadId } : {}),
    } } : {}) };
    if (payload.image && !uploadId && row.image_size <= INLINE_LIMIT) {
      payload.image.pngBase64 = readFileSync(row.image_path!).toString('base64');
      if (captureEnvelopeBytes(payload) > this.maxMessageBytes) delete payload.image.pngBase64;
    }
    return payload;
  }
  private quarantine(row: CaptureRow): void {
    this.options.journal.db.prepare("UPDATE captures SET state='quarantined', record=?, image_path=NULL, image_size=0 WHERE capture_id=?")
      .run(JSON.stringify({ diagnostic: 'capture_envelope_too_large' }), row.capture_id);
    if (row.image_path) rmSync(row.image_path, { force: true });
    this.inFlight.delete(row.capture_id); this.options.diagnostic?.('capture_envelope_too_large');
  }
  flush(): void {
    if (this.closed) return;
    this.prune();
    if (!this.sender || this.uploading.size > 0) return;
    // Keep at most one image in the WebSocket send buffer; the durable queue can be 500 MiB.
    if ([...this.inFlight.values()].some(sentAt => this.now() - sentAt < 30_000)) return;
    for (const row of this.rows()) {
      if (row.state === 'quarantined' || row.state === 'deferred' || this.now() - (this.inFlight.get(row.capture_id) ?? -Infinity) < 30_000) continue;
      try {
        const payload = this.payload(row);
        if (captureEnvelopeBytes(payload) > this.maxMessageBytes) { this.quarantine(row); continue; }
        this.sender(payload); this.inFlight.set(row.capture_id, this.now());
        if (!this.firstSent.has(row.capture_id)) {
          this.firstSent.set(row.capture_id, this.now());
          this.options.diagnostic?.(`capture_timing captureId=${row.capture_id} admitted→sent ms=${Math.max(0, this.now() - row.created_at)}`);
        }
        this.options.journal.db.prepare('UPDATE captures SET attempts=attempts+1 WHERE capture_id=?').run(row.capture_id);
        break;
      } catch (error) {
        if ((error as { code?: string }).code === 'message_too_large') { this.quarantine(row); continue; }
        this.options.diagnostic?.('capture_send_failed'); break;
      }
    }
  }
  async receive(kind: DeviceEnvelope['kind'], payload: unknown): Promise<void> {
    if (!this.sender) return;
    if (kind === 'capture.resume') { this.inFlight.clear(); this.options.journal.db.prepare("UPDATE captures SET state='queued' WHERE state!='quarantined'").run(); this.flush(); return; }
    const id = (payload as { captureId: string }).captureId; const row = this.row(id);
    if (!row) return;
    if (kind === 'capture.stored') {
      this.options.journal.db.prepare('INSERT OR REPLACE INTO capture_receipts VALUES (?,?,?,?)').run(id, this.now(), row.image_hash, row.document_key);
      const sentAt = this.firstSent.get(id) ?? this.inFlight.get(id);
      this.options.diagnostic?.(`capture_timing captureId=${id} admitted→sent ms=${sentAt === undefined ? 'unknown' : Math.max(0, sentAt - row.created_at)} sent→stored ms=${sentAt === undefined ? 'unknown' : Math.max(0, this.now() - sentAt)} admitted→stored ms=${Math.max(0, this.now() - row.created_at)}`);
      this.remove(row); this.flush();
    } else if (kind === 'capture.deferred') {
      this.options.journal.db.prepare("UPDATE captures SET state='deferred' WHERE capture_id=?").run(id);
      this.inFlight.delete(id); this.options.diagnostic?.('capture_' + (payload as { reason: string }).reason); this.flush();
    } else if (kind === 'capture.upload_required') {
      if (this.uploading.has(id)) return;
      this.uploading.add(id);
      const task = this.upload(row, payload as CaptureUploadRequired);
      this.uploads.add(task); try { await task; } finally { this.uploads.delete(task); this.uploading.delete(id); }
    }
  }
  private async upload(row: CaptureRow, message: CaptureUploadRequired): Promise<void> {
    const generation = this.generation; const ticket = message.uploadTicket;
    if (!row.image_path || ticket.maxBytes < row.image_size || Date.parse(ticket.expiresAt) <= this.now()) throw Error('capture_upload_invalid');
    const url = secureUrl(ticket.uploadUrl, this.options.cloudUrl);
    // Tickets come from the authenticated channel, but never forward a bearer token to another origin.
    if (url.origin !== new URL(this.options.cloudUrl).origin) throw Error('capture_upload_origin');
    // Save identity before PUT. Cloud reconciles an uncertain PUT via its upload intent.
    const received = row.upload_id === ticket.uploadId && row.upload_status === 'received';
    if (!received) {
      this.options.journal.db.prepare('INSERT OR REPLACE INTO capture_uploads VALUES (?,?,?)').run(row.capture_id, ticket.uploadId, 'pending');
      const response = await (this.options.fetch ?? fetch)(url, { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(readFileSync(row.image_path)) });
      if (!response.ok) {
        const error = await response.json().catch(() => ({})) as { error?: { code?: string }; code?: string };
        if (response.status !== 409 || (error.error?.code ?? error.code) !== 'upload_completed') throw Error('capture_upload_failed');
      } else await response.body?.cancel();
      this.options.journal.db.prepare('INSERT OR REPLACE INTO capture_uploads VALUES (?,?,?)').run(row.capture_id, ticket.uploadId, 'received');
    }
    if (generation === this.generation && this.sender && this.row(row.capture_id)) this.sender(this.payload(row, ticket.uploadId));
  }
  start(): void {
    this.absorbSpool();
    this.timer ??= setInterval(() => { try { this.absorbSpool(); this.flush(); } catch { this.options.diagnostic?.('capture_maintenance_failed'); } }, 15_000);
    this.timer.unref();
    if (process.platform !== 'win32' || this.bridge) return;
    const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    this.bridge = spawn(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(CAPTURE_PIPE_BRIDGE, 'utf16le').toString('base64')],
      { windowsHide: true, env: { ...process.env, AIMO_CAPTURE_PIPE: capturePipeName() }, stdio: 'pipe' });
    const child = this.bridge;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => { if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(this.admit(line)) + '\n'); });
    child.stdin.on('error', () => this.options.diagnostic?.('capture_pipe_failed'));
    const errors = capturePipeDiagnostics(child.stderr, this.options.diagnostic);
    child.on('error', () => this.options.diagnostic?.('capture_pipe_failed'));
    child.on('close', () => { lines.close(); errors.close(); this.bridge = undefined; this.options.diagnostic?.('capture_pipe_stopped'); });
  }
  async close(): Promise<void> {
    this.closed = true; this.disconnect(); if (this.timer) clearInterval(this.timer); this.timer = undefined;
    const child = this.bridge;
    if (child && child.exitCode === null) await new Promise<void>(resolve => { child.once('close', () => resolve()); child.kill(); });
    await Promise.allSettled([...this.uploads]);
  }
}

// Node does not expose named-pipe DACL creation. This small .NET bridge owns only
// pipe framing; admission and persistence stay above. Matches CurrentUserPipeSecurity:
// protected DACL, current SID owner, one FullControl allow ACE, no default ACL fallback.
export const CAPTURE_PIPE_BRIDGE = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($null -eq $sid) { throw 'capture_owner_unavailable' }
$acl=New-Object System.IO.Pipes.PipeSecurity
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($sid)
$acl.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($sid,'FullControl','Allow')))
while ($true) {
  $pipe=New-Object System.IO.Pipes.NamedPipeServerStream($env:AIMO_CAPTURE_PIPE,'InOut',1,'Byte','Asynchronous',65536,65536,$acl)
  try {
    $pipe.WaitForConnection()
    $buffer=New-Object byte[] 65536
    $data=New-Object System.IO.MemoryStream
    try {
      $done=$false
      while (-not $done) {
        $read=$pipe.ReadAsync($buffer,0,$buffer.Length)
        if (-not $read.Wait(2000)) { throw 'capture_read_timeout' }
        $n=$read.Result
        if ($n -eq 0) { throw 'capture_incomplete' }
        $end=[Array]::IndexOf($buffer,[byte]10,0,$n)
        $take=if ($end -ge 0) { $end+1 } else { $n }
        if ($data.Length+$take -gt 12582912) { throw 'frame_too_large' }
        $data.Write($buffer,0,$take)
        $done=$end -ge 0
      }
      [Console]::WriteLine([System.Text.Encoding]::UTF8.GetString($data.ToArray()).TrimEnd([char]10))
      $reply=[Console]::ReadLine()
      if ($null -eq $reply) { exit }
      $bytes=[System.Text.Encoding]::UTF8.GetBytes($reply+[char]10)
      $write=$pipe.WriteAsync($bytes,0,$bytes.Length)
      if (-not $write.Wait(2000)) { throw 'capture_write_timeout' }
    } finally { $data.Dispose() }
  } catch { [Console]::Error.WriteLine('capture_pipe_frame_failed '+$_.Exception.GetType().Name+': '+$_.Exception.Message) }
  finally { $pipe.Dispose() }
}
} catch { [Console]::Error.WriteLine('capture_pipe_start_failed '+$_.Exception.GetType().Name+': '+$_.Exception.Message); exit 1 }
`;
