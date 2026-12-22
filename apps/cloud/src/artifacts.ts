// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { closeSync, createReadStream, createWriteStream, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { assertContract } from '@aimo/contracts';
import type { Artifact, ArtifactRef, DownloadTicket, UploadCompleteRequest, UploadCompleteResponse, UploadIntentStatus, UploadRequest, UploadTicket } from '@aimo/contracts';
import { Auth, secret } from './auth.js';
import type { Actor } from './auth.js';
import type { ExecutionRecord, RunRecord } from './records.js';
import { Store, USAGE_EXACT_RATIO, bytesHash, digest, durableWrite, fail, id, now } from './store.js';
import { captureKey, type AdmittedCapture } from './capture-inbox.js';
import { MAX_CAPTURE_PNG_BYTES, validateCapturePng } from './capture-png.js';
import { noteArtifactPreview } from './project-preview.js';
import { ANCHOR_MEDIA_TYPE, anchorPublicationKey, canonicalAnchorJson, validateAnchorContent, type AnchorAuthor, type AnchorPublicationRecord } from './anchor-entities.js';
import { resourceContentVersion } from './design-workflows/intent-links.js';
import type { ProjectResource } from './design-workflows/model.js';
interface UploadRecord { ticket: UploadTicket; projectId: string; actor: Actor; request: UploadRequest; received?: { size: number; hash: string }; completed?: UploadCompleteResponse; }
interface UploadIntentRecord { uploadId: string; requestHash: string; }
interface DownloadRecord { projectId: string; actor: Actor; ref: ArtifactRef; expiresAt: string; purpose?: DownloadPurpose; }
type DownloadPurpose = 'preview' | 'download' | 'execution_input';
const DOWNLOAD_TICKET_MS = 5 * 60_000;
/** Preview tickets are reused per actor and artifact version so the browser cache keys stay stable. */
const PREVIEW_TICKET_MS = 24 * 60 * 60_000;
/** Current size of a regular file, or 0 when it does not exist. */
function fileBytes(path: string): number { try { const stat = lstatSync(path); return stat.isFile() ? stat.size : 0; } catch { return 0; } }
const sameRef = (a: ArtifactRef, b: ArtifactRef): boolean => a.artifactId === b.artifactId && a.version === b.version;
const actorIdentity = (actor: Actor): string => actor.kind + ':' + (actor.kind === 'user' ? actor.principalId : actor.deviceId);
const uploadIntentKey = (actor: Actor, projectId: string, intentId: string): string => digest({ actor: actorIdentity(actor), projectId, intentId });
function executionInput(execution: ExecutionRecord, ref: ArtifactRef): boolean {
  const call = execution.submit.operationOrCode;
  return execution.submit.inputBindings.some(b => sameRef(b.artifactRef, ref))
    || (call.kind === 'code' && (sameRef(call.codeArtifactRef, ref) || !!call.supportFiles?.some(file => sameRef(file.artifactRef, ref))))
    || (call.kind === 'sequence' && call.steps.some(step => step.kind === 'code' && sameRef(step.codeArtifactRef, ref)));
}
export type VisualFormat = 'svg' | 'html' | 'mermaid' | 'anchor';
export const VISUAL_MAX_CHARS = 524288;
/** The canvas reads at most this many bytes of a visual (web visual-preview.ts VISUAL_READ_LIMIT). */
export const VISUAL_MAX_BYTES = 1024 * 1024;
/** Kind, media type and file extension of each visual format; the Web picks its renderer from the media type. */
export const VISUAL_FORMATS: Record<VisualFormat, { kind: Artifact['kind']; mediaType: string; extension: string }> = {
  anchor: { kind: 'json', mediaType: ANCHOR_MEDIA_TYPE, extension: '.anchor.json' },
  svg: { kind: 'image', mediaType: 'image/svg+xml', extension: '.svg' },
  html: { kind: 'file', mediaType: 'text/html', extension: '.html' },
  mermaid: { kind: 'file', mediaType: 'text/vnd.mermaid', extension: '.mmd' },
};

export class Artifacts {
  private readonly writing = new Set<string>();
  constructor(readonly store: Store, readonly auth: Auth, readonly baseUrl: string, readonly available: (artifact: Artifact) => void, readonly maxFileBytes = 128 * 1024 * 1024, readonly maxStorageBytes = 2 * 1024 * 1024 * 1024) {}
  path(ref: ArtifactRef): string { return join(this.store.directory, 'artifacts', ref.artifactId + '-' + ref.version); }
  get(ref: ArtifactRef): Artifact {
    const artifact = this.store.require<Artifact>('artifact', ref.artifactId + ':' + ref.version);
    if (artifact.availability === 'available' && !existsSync(this.path(ref))) fail(503, 'artifact_missing', 'storage', 'Artifact metadata exists but content is missing.');
    return this.present(artifact);
  }
  private present(artifact: Artifact): Artifact {
    if (artifact.origin === 'uploaded') return { ...artifact, presentation: 'reference' };
    const execution = artifact.sourceExecutionId ? this.store.get<ExecutionRecord>('execution', artifact.sourceExecutionId) : undefined;
    const evidence = execution?.result?.report?.dataArtifactRef;
    // Connector reserves these names for its two process JSON outputs; dataArtifactRef
    // holds only the last one when both are emitted. This also covers legacy uploads.
    const processReport = artifact.sourceExecutionId && artifact.kind === 'json' && ['result.json', 'script-result.json'].includes(artifact.name);
    if (processReport || evidence && sameRef(evidence, artifact)) return { ...artifact, presentation: 'evidence' };
    const source = artifact.sourceRunId ? this.store.get<RunRecord>('run', artifact.sourceRunId) : undefined;
    return { ...artifact, presentation: source?.completion && source.run.deliverableRefs?.some(ref => sameRef(ref, artifact)) ? 'deliverable' : 'intermediate' };
  }
  authorize(actor: Actor, ref: ArtifactRef): Artifact {
    const artifact = this.get(ref);
    if (actor.kind === 'device') {
      const allowed = this.store.all<ExecutionRecord>('execution').some(e => {
        if (!e.sent || e.submit.target.deviceId !== actor.deviceId || e.submit.projectId !== artifact.projectId || !executionInput(e, ref)) return false;
        try { this.auth.executionDevice(e); return true; } catch { return false; }
      });
      if (!allowed) fail(403, 'artifact_forbidden', 'auth', 'Artifact is not assigned to an execution on this device.');
    } else this.auth.authorize(actor, artifact.projectId);
    return artifact;
  }
  list(projectId: string): Artifact[] { return this.store.byProject<Artifact>('artifact', projectId).map(a => this.present(a)); }
  validateSource(actor: Actor, projectId: string, request: UploadRequest): void {
    let assigned: ExecutionRecord | undefined;
    if (actor.kind === 'device' && !request.sourceExecutionId && request.clientRequestId) {
      const capture = this.store.get<AdmittedCapture>('capture_admission', captureKey(actor.deviceId, request.clientRequestId));
      if (capture) {
        this.auth.useDevice(capture.principalId, actor.deviceId, projectId);
        if (capture.projectId !== projectId || !capture.image || request.sourceRunId || request.parentRefs.length || request.purpose !== 'reference'
          || request.name !== 'capture.png' || request.kind !== 'image' || request.mediaType !== 'image/png' || request.size !== capture.image.size || request.expectedContentHash !== capture.image.sha256)
          fail(403, 'capture_upload_forbidden', 'auth', 'Upload must match an admitted capture for this device and project.');
        return;
      }
    }
    if (actor.kind === 'device') {
      if (!request.sourceExecutionId) fail(403, 'execution_required', 'auth', 'Device uploads require an assigned source execution.');
      assigned = this.auth.assignedExecution(actor.deviceId, request.sourceExecutionId);
      if (assigned.submit.projectId !== projectId || assigned.submit.runId !== request.sourceRunId) fail(403, 'execution_forbidden', 'auth', 'Output must belong to the assigned execution.');
    } else this.auth.authorize(actor, projectId);
    if (/[\\/]/.test(request.name)) fail(400, 'artifact_name_invalid', 'validation', 'Artifact name must be a filename without a local path.');
    for (const parent of request.parentRefs) {
      // Recovery may cite a previously assigned input without downloading it again.
      const artifact = assigned ? this.get(parent) : this.authorize(actor, parent);
      if (artifact.projectId !== projectId || (assigned && !executionInput(assigned, parent) && artifact.sourceExecutionId !== assigned.submit.executionId)) fail(403, 'artifact_forbidden', 'auth', 'Parent artifact is not assigned to this execution.');
    }
    if (request.sourceRunId) {
      const run = this.store.require<RunRecord>('run', request.sourceRunId);
      if (run.projectId !== projectId) fail(403, 'run_forbidden', 'auth', 'Source task belongs to another project.');
    }
    if (request.sourceExecutionId) {
      const execution = this.store.require<ExecutionRecord>('execution', request.sourceExecutionId);
      if (execution.submit.projectId !== projectId || execution.submit.runId !== request.sourceRunId || (actor.kind === 'device' && execution.submit.target.deviceId !== actor.deviceId)) fail(403, 'execution_forbidden', 'auth', 'Source execution is not assigned to this actor.');
      if (execution.snapshot.transferClosed) fail(409, 'transfer_closed', 'conflict', 'Output transfer was explicitly closed; its missing outputs remain unavailable.');
    } else if (actor.kind === 'device') fail(403, 'execution_required', 'auth', 'Device uploads require an assigned source execution.');
  }
  capacity(size: number): void {
    this.store.admit();
    if (size > this.maxFileBytes) fail(413, 'artifact_too_large', 'validation', 'File exceeds the configured upload limit.');
    // Disk files remain charged even when a ticket expires or a metadata commit was lost: the running total
    // starts from a folder walk and is re-walked when stale, changed by another writer, or near the limit.
    // Only unfinished uploads are read; completed ones are already on disk and in the total.
    let reserved = 0;
    for (const row of this.store.db.prepare("SELECT data FROM records WHERE bucket='upload' AND json_extract(data,'$.completed') IS NULL").all()) {
      const upload = JSON.parse(row.data as string) as UploadRecord;
      const writing = this.writing.has(upload.ticket.uploadId);
      if (Date.parse(upload.ticket.expiresAt) <= Date.now() && !writing) continue;
      // Bytes still streaming are not yet in the total, so a writing upload keeps its full reservation.
      const staged = writing ? 0 : fileBytes(join(this.store.directory, 'uploads', upload.ticket.uploadId + '.part'));
      const persisted = fileBytes(this.path({ artifactId: upload.ticket.uploadId, version: 1 }));
      reserved += Math.max(0, upload.request.size - Math.max(staged, persisted));
    }
    let occupied = this.store.artifactUsage.current();
    if (occupied + reserved + size > this.maxStorageBytes * USAGE_EXACT_RATIO) occupied = this.store.artifactUsage.current(true);
    if (occupied + reserved + size > this.maxStorageBytes) fail(507, 'artifact_capacity', 'storage', 'Artifact capacity reached. No files or deduplication records were deleted.');
    this.store.admit(reserved + size);
  }
  create(actor: Actor, projectId: string, request: UploadRequest): UploadTicket {
    this.validateSource(actor, projectId, request);
    const key = request.clientRequestId ? uploadIntentKey(actor, projectId, request.clientRequestId) : undefined;
    return this.store.transaction(() => {
      const intent = key ? this.store.get<UploadIntentRecord>('upload_intent', key) : undefined;
      if (intent) {
        if (intent.requestHash !== digest(request)) fail(409, 'upload_intent_conflict', 'conflict', 'Upload intent was used for different content or metadata.');
        const upload = this.store.require<UploadRecord>('upload', intent.uploadId);
        this.uploadOwner(actor, upload);
        if (upload.completed || Date.parse(upload.ticket.expiresAt) > Date.now()) return upload.ticket;
        if (this.writing.has(upload.ticket.uploadId)) fail(409, 'upload_busy', 'busy', 'Upload content is already being received.');
        // Expired reservations are excluded by capacity(). Charge only bytes not already on disk,
        // then renew this identity so even a crash between rename and metadata commit is recoverable.
        const staged = Math.max(fileBytes(join(this.store.directory, 'uploads', upload.ticket.uploadId + '.part')), fileBytes(this.path({ artifactId: upload.ticket.uploadId, version: 1 })));
        this.capacity(Math.max(0, request.size - staged));
        upload.ticket = { ...upload.ticket, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), uploadToken: secret() };
        upload.actor = actor;
        this.store.put('upload', upload.ticket.uploadId, upload);
        return upload.ticket;
      }
      this.capacity(request.size);
      const uploadId = id();
      const ticket: UploadTicket = { uploadId, maxBytes: Math.min(request.size, this.maxFileBytes), expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), uploadUrl: '/api/v1/uploads/' + uploadId + '/content', uploadToken: secret() };
      this.store.put('upload', uploadId, { ticket, projectId, actor, request } satisfies UploadRecord);
      if (key) this.store.put('upload_intent', key, { uploadId, requestHash: digest(request) } satisfies UploadIntentRecord);
      return ticket;
    });
  }
  private uploadOwner(actor: Actor, upload: UploadRecord): void {
    if (actorIdentity(actor) !== actorIdentity(upload.actor)) fail(403, 'upload_forbidden', 'auth', 'Upload belongs to another actor.');
  }
  intent(actor: Actor, projectId: string, intentId: string): UploadIntentStatus {
    // The lookup key includes actor kind and principal/device ID; another authorized project member
    // sees the same not-found result as a nonexistent intent, even when its hash or ID is known.
    if (actor.kind === 'user') this.auth.authorize(actor, projectId);
    const intent = this.store.require<UploadIntentRecord>('upload_intent', uploadIntentKey(actor, projectId, intentId));
    const upload = this.store.require<UploadRecord>('upload', intent.uploadId);
    this.uploadOwner(actor, upload);
    if (upload.projectId !== projectId) fail(403, 'upload_forbidden', 'auth', 'Upload belongs to another project.');
    this.validateSource(actor, projectId, upload.request);
    if (upload.completed) {
      // Source assignment was checked above. Device output recovery is not a device input
      // download, so it must not require this completed output to be assigned as a new input.
      const artifact = this.get(upload.completed.artifactRef);
      if (artifact.availability !== 'available') fail(503, 'artifact_missing', 'storage', 'Completed upload content is unavailable.');
      return { state: 'completed', ticket: upload.ticket, completed: upload.completed };
    }
    const durablePath = existsSync(join(this.store.directory, 'uploads', upload.ticket.uploadId + '.part'))
      ? join(this.store.directory, 'uploads', upload.ticket.uploadId + '.part') : this.path({ artifactId: upload.ticket.uploadId, version: 1 });
    if (!this.writing.has(upload.ticket.uploadId) && upload.received && existsSync(durablePath) && fileBytes(durablePath) === upload.received.size) {
      return { state: 'received', ticket: upload.ticket, received: { size: upload.received.size, contentHash: upload.received.hash } };
    }
    return { state: 'pending', ticket: upload.ticket };
  }
  async receive(uploadId: string, token: string, stream: IncomingMessage): Promise<{ uploadId: string; receivedBytes: number }> {
    const upload = this.store.require<UploadRecord>('upload', uploadId);
    if (token !== upload.ticket.uploadToken || Date.parse(upload.ticket.expiresAt) <= Date.now()) fail(401, 'upload_ticket_expired', 'auth', 'Upload ticket is invalid or expired.');
    this.validateSource(upload.actor, upload.projectId, upload.request);
    if (this.writing.has(uploadId)) fail(409, 'upload_busy', 'busy', 'Upload content is already being received.');
    if (upload.completed) fail(409, 'upload_completed', 'conflict', 'Completed artifact content is immutable.');
    this.writing.add(uploadId);
    const temporary = join(this.store.directory, 'uploads', uploadId + '.part');
    const hash = createHash('sha256'); let received = 0;
    try {
      // The streamed hash is the completion evidence, so no earlier evidence may outlive a replaced .part.
      if (upload.received) { delete upload.received; this.store.put('upload', uploadId, upload); }
      const previous = fileBytes(temporary);
      if (previous) { unlinkSync(temporary); this.store.noteArtifactBytes(-previous); }
      await pipeline(stream, new Transform({ transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > upload.ticket.maxBytes) return done(new Error('upload_limit'));
        hash.update(chunk); done(null, chunk);
      } }), createWriteStream(temporary, { flags: 'w', mode: 0o600 }));
      this.validateSource(upload.actor, upload.projectId, upload.request);
      const contentFd = openSync(temporary, 'r'); try { fsyncSync(contentFd); } finally { closeSync(contentFd); }
      const contentHash = 'sha256:' + hash.digest('hex');
      if (upload.request.expectedContentHash && (contentHash !== upload.request.expectedContentHash || received !== upload.request.size)) fail(422, 'content_hash_mismatch', 'validation', 'Uploaded content differs from the upload intent.');
      upload.received = { size: received, hash: contentHash };
      this.store.put('upload', uploadId, upload); this.store.noteArtifactBytes(received);
      return { uploadId, receivedBytes: received };
    } catch (error) {
      if (existsSync(temporary)) unlinkSync(temporary);
      if ((error as Error).message === 'upload_limit') fail(413, 'artifact_too_large', 'validation', 'Upload exceeds its ticket limit.');
      throw error;
    } finally { this.writing.delete(uploadId); }
  }
  complete(actor: Actor, uploadId: string, request: UploadCompleteRequest): UploadCompleteResponse {
    const upload = this.store.require<UploadRecord>('upload', uploadId);
    this.uploadOwner(actor, upload);
    this.validateSource(actor, upload.projectId, upload.request);
    if (upload.completed) {
      if (upload.completed.artifact.size !== request.size || upload.completed.artifact.contentHash !== request.contentHash) fail(409, 'upload_conflict', 'conflict', 'Completion differs from the immutable artifact.');
      return upload.completed;
    }
    if (Date.parse(upload.ticket.expiresAt) <= Date.now()) fail(410, 'upload_expired', 'validation', 'Upload ticket expired before completion.');
    const temporary = join(this.store.directory, 'uploads', uploadId + '.part');
    const durablePath = existsSync(temporary) ? temporary : this.path({ artifactId: uploadId, version: 1 });
    if (this.writing.has(uploadId) || !upload.received || !existsSync(durablePath)) fail(409, 'upload_incomplete', 'conflict', 'Content has not been fully received.');
    if (upload.received.size !== request.size || request.size !== upload.request.size || upload.received.hash !== request.contentHash || upload.request.expectedContentHash && upload.request.expectedContentHash !== request.contentHash || statSync(durablePath).size !== request.size) fail(422, 'content_hash_mismatch', 'validation', 'Uploaded content hash or size does not match.');
    const generated = !!upload.request.sourceRunId;
    // The anchor media type is reserved for validated publication, never caller-supplied uploads.
    const anchorUpload = upload.request.mediaType.split(';', 1)[0]!.trim().toLowerCase() === ANCHOR_MEDIA_TYPE || upload.request.name.toLowerCase().endsWith('.anchor.json');
    const capture = actor.kind === 'device' && !upload.request.sourceExecutionId && upload.request.clientRequestId && this.store.get<AdmittedCapture>('capture_admission', captureKey(actor.deviceId, upload.request.clientRequestId));
    if (capture) {
      if (request.size > MAX_CAPTURE_PNG_BYTES) fail(422, 'capture_image_invalid', 'validation', 'Upload a PNG no larger than 8 MiB for this capture.');
      validateCapturePng(readFileSync(durablePath), 422);
    }
    const artifact = assertContract<Artifact>('Artifact', { ...(capture ? { source: 'host_capture' } : {}), artifactId: uploadId, version: 1, projectId: upload.projectId, name: upload.request.name, mediaType: anchorUpload ? 'application/json' : upload.request.mediaType, kind: anchorUpload ? 'json' : upload.request.kind, size: request.size, contentHash: request.contentHash, availability: 'available', origin: generated ? 'generated' : 'uploaded', previewRefs: [], parentRefs: upload.request.parentRefs, createdAt: now(), ...(upload.request.sourceRunId ? { sourceRunId: upload.request.sourceRunId } : { uploadedBy: actor.kind === 'user' ? actor.principalId : actor.deviceId }), ...(upload.request.sourceExecutionId ? { sourceExecutionId: upload.request.sourceExecutionId } : {}) });
    const artifactRef = { artifactId: artifact.artifactId, version: artifact.version };
    // received.hash was computed over exactly the bytes streamed to this fsynced file; re-reading it would only repeat that hash.
    if (durablePath === temporary) { renameSync(temporary, this.path(artifactRef)); this.store.noteArtifactBytes(0); }
    const directoryFd = openSync(join(this.store.directory, 'artifacts'), 'r'); try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
    const result = { artifactRef, artifact };
    this.store.transaction(() => { this.store.put('artifact', artifact.artifactId + ':1', artifact); upload.completed = result; this.store.put('upload', uploadId, upload); noteArtifactPreview(this.store, artifact); this.available(artifact); });
    return result;
  }
  createCode(projectId: string, runId: string, name: string, content: string): ArtifactRef {
    return this.createManaged(projectId, runId, name, content, 'code', 'text/plain');
  }
  /** An agent-made drawing, page or diagram: untrusted text the canvas shows without running it (canvas-visual-artifacts). */
  createVisual(projectId: string, runId: string, name: string, format: VisualFormat, content: string, author?: Extract<AnchorAuthor, { kind: 'agent' }>): ArtifactRef {
    const spec = VISUAL_FORMATS[format];
    if (!spec) fail(400, 'visual_format_invalid', 'validation', 'format must be svg, html, mermaid or anchor.');
    if (format === 'anchor') {
      if (!author || author.runId !== runId) fail(400, 'anchor_author_required', 'validation', '锚点需要服务器提供运行与工具调用作者');
      return this.createAnchor(projectId, name, content, author);
    }
    if (!content.trim().length || content.length > VISUAL_MAX_CHARS || Buffer.byteLength(content) > VISUAL_MAX_BYTES) fail(413, 'visual_content_size', 'validation', `Visual content must hold 1 to ${VISUAL_MAX_CHARS} characters and at most ${VISUAL_MAX_BYTES} UTF-8 bytes.`);
    if (format === 'svg' && !/<svg[\s>]/i.test(content)) fail(400, 'visual_svg_invalid', 'validation', 'SVG content must contain an <svg> element.');
    const trimmed = name.trim() || 'visual', fileName = trimmed.toLowerCase().endsWith(spec.extension) ? trimmed : trimmed + spec.extension;
    return this.createManaged(projectId, runId, fileName, content, spec.kind, spec.mediaType);
  }
  /** Both entry points share reference/chain validation; only the trusted author grants human editing. */
  createAnchor(projectId: string, name: string, content: string, author: AnchorAuthor, expectedParent?: ArtifactRef | null): ArtifactRef {
    const anchor = validateAnchorContent(content, {
      projectId, author, getArtifact: ref => this.get(ref),
      getAnchorPublication: ref => this.store.get<AnchorPublicationRecord>('anchor_publication', anchorPublicationKey(projectId, ref.artifactId)),
      readArtifact: ref => { const artifact = this.get(ref); if (artifact.size > VISUAL_MAX_BYTES) fail(400, 'anchor_invalid', 'validation', '父版内容超过上限'); return readFileSync(this.path(ref), 'utf8'); },
      resourceExists: (resourceId, contentVersion) => {
        const resource = this.store.get<ProjectResource>('design_resource', resourceId);
        if (!resource || resource.projectId !== projectId) return false;
        const sources = { latestArtifact: (artifactId: string) => this.list(projectId).filter(a => a.artifactId === artifactId && a.availability === 'available').sort((a, b) => b.version - a.version)[0], run: (runId: string) => this.store.get<RunRecord>('run', runId) };
        const ref = resource.artifactRef ?? (resource.location && 'upload' in resource.location ? resource.location.upload : undefined);
        if (ref) {
          const exact = /^artifact:(.+)@(\d+)$/.exec(contentVersion);
          if (!exact || exact[1] !== ref.artifactId || !Number.isSafeInteger(Number(exact[2])) || Number(exact[2]) < 1) return false;
          try { const artifact = this.get({ artifactId: exact[1], version: Number(exact[2]) }); return artifact.projectId === projectId && artifact.availability === 'available'; } catch { return false; }
        }
        return resourceContentVersion(resource, sources) === contentVersion;
      },
    });
    if (expectedParent !== undefined && canonicalAnchorJson(anchor.parentAnchorRef) !== canonicalAnchorJson(expectedParent)) fail(400, 'anchor_parent_mismatch', 'validation', '请求父版与锚点内容不一致');
    const title = name.trim() || anchor.title, fileName = title.toLowerCase().endsWith('.anchor.json') ? title : title + '.anchor.json';
    // Persist provenance and metadata together: a partial publish must never become a trusted parent.
    return this.store.transaction(() => {
      const ref = this.createManaged(projectId, author.kind === 'agent' ? author.runId : undefined, fileName, canonicalAnchorJson(anchor), 'json', ANCHOR_MEDIA_TYPE, anchor.parentAnchorRef ? [anchor.parentAnchorRef] : [], author.kind === 'human' ? author.principalId : undefined);
      this.store.put('anchor_publication', anchorPublicationKey(projectId, ref.artifactId), {
        version: ref.version, anchorId: anchor.anchorId, authorsKind: anchor.authors.map(value => value.kind),
        parentAnchorRef: anchor.parentAnchorRef, publishedAt: this.get(ref).createdAt, channel: author.kind,
      } satisfies AnchorPublicationRecord);
      return ref;
    });
  }
  createManaged(projectId: string, runId: string | undefined, name: string, content: string | Buffer, kind: Artifact['kind'], mediaType: string, parentRefs: ArtifactRef[] = [], uploadedBy?: string, source?: Artifact['source'], artifactId = id()): ArtifactRef {
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content; this.capacity(bytes.length);
    const artifact = assertContract<Artifact>('Artifact', { ...(source ? { source } : {}), artifactId, version: 1, projectId, name, mediaType, kind, size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', origin: runId ? 'generated' : 'uploaded', previewRefs: [], ...(runId ? { sourceRunId: runId } : { uploadedBy }), parentRefs, createdAt: now() });
    const ref = { artifactId: artifact.artifactId, version: 1 };
    durableWrite(this.path(ref), bytes, true); this.store.noteArtifactBytes(bytes.length);
    // The directory entry must be durable before metadata (and any anchor publication record) commits.
    const directoryFd = openSync(join(this.store.directory, 'artifacts'), 'r'); try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
    this.store.transaction(() => { this.store.put('artifact', artifact.artifactId + ':1', artifact); noteArtifactPreview(this.store, artifact); this.available(artifact); });
    return ref;
  }
  ticket(actor: Actor, ref: ArtifactRef, purpose: DownloadPurpose = 'download'): DownloadTicket {
    const artifact = this.authorize(actor, ref);
    if (artifact.availability !== 'available') fail(409, 'artifact_unavailable', 'conflict', 'Artifact is not yet available.');
    const present = (ticket: string, expiresAt: string): DownloadTicket => ({ artifactRef: ref, downloadUrl: '/api/v1/artifact-content/' + ticket, expiresAt, contentHash: artifact.contentHash, size: artifact.size });
    // One actor session sees one preview URL per immutable artifact version, so its cached response is reused.
    const reuseKey = purpose === 'preview' ? digest({ actor, ref, contentHash: artifact.contentHash }) : undefined;
    if (reuseKey) {
      const reused = this.store.get<string>('preview_ticket', reuseKey);
      const record = reused ? this.store.get<DownloadRecord>('download', reused) : undefined;
      if (reused && record && Date.parse(record.expiresAt) - Date.now() > DOWNLOAD_TICKET_MS) return present(reused, record.expiresAt);
    }
    const ticket = secret(); const expiresAt = new Date(Date.now() + (reuseKey ? PREVIEW_TICKET_MS : DOWNLOAD_TICKET_MS)).toISOString();
    this.store.transaction(() => {
      this.store.put('download', ticket, { projectId: artifact.projectId, actor, ref, expiresAt, purpose } satisfies DownloadRecord);
      if (reuseKey) this.store.put('preview_ticket', reuseKey, ticket);
    });
    return present(ticket, expiresAt);
  }
  async download(ticket: string, response: ServerResponse, ifNoneMatch?: string): Promise<void> {
    const record = this.store.get<DownloadRecord>('download', ticket);
    if (!record || Date.parse(record.expiresAt) <= Date.now()) fail(401, 'download_ticket_expired', 'auth', 'Download ticket is invalid or expired.');
    // A preview ticket lives longer than a download ticket, so it also ends with the browser session that created it.
    if (record.purpose === 'preview' && record.actor.kind === 'user') this.auth.session(record.actor);
    const artifact = this.authorize(record.actor, record.ref);
    const filename = "filename*=UTF-8''" + encodeURIComponent(artifact.name);
    // Bytes stay application/octet-stream + nosniff for every purpose: an uploaded HTML/SVG is never rendered on this origin.
    const common = { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' };
    if (record.purpose === 'preview') {
      // A preview URL maps to one immutable artifact version (and its contentHash), and access was re-checked above.
      const etag = '"' + artifact.contentHash + '"';
      const headers = { ...common, 'Content-Disposition': 'inline; ' + filename, 'Cache-Control': 'private, max-age=31536000, immutable', ETag: etag, 'Content-Security-Policy': "default-src 'none'; sandbox" };
      if (ifNoneMatch?.split(',').some(value => value.trim() === etag)) { response.writeHead(304, headers); response.end(); return; }
      response.writeHead(200, { ...headers, 'Content-Length': artifact.size });
    } else response.writeHead(200, { ...common, 'Content-Length': artifact.size, 'Content-Disposition': 'attachment; ' + filename, 'Cache-Control': 'private, no-store' });
    try { await pipeline(createReadStream(this.path(record.ref)), response); }
    catch (error) {
      // The reader went away mid-body (a preview released or the tab closed): nothing failed on this side, so it is not a
      // service fault. Before this, every aborted large GLB preview was logged as `internal_fault` "Premature close".
      if ((error as NodeJS.ErrnoException)?.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
      throw error;
    }
  }
}
