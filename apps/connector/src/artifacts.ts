// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, extname, basename } from 'node:path';
import { assertContract, assertResponse, parseJson } from '@aimo/contracts/executor';
import type { ArtifactRef, ExecutionSubmit, DownloadTicket, UploadTicket, UploadCompleteResponse, SchemaName, Artifact, ApiError } from '@aimo/contracts/executor';
import { Journal } from './journal.js';
import { ConnectorFailure, serviceTrace } from './errors.js';
import { confinedPath, privateDirectory, secureUrl } from './security.js';
import { writeDiagnostic } from './diagnostics-log.js';

/** Native model files stay on the device: they are written for the user and never uploaded to the Cloud. */
export const isNativeModel = (path: string): boolean => ['.3dm', '.gh', '.ghx'].includes(extname(path).toLowerCase());
export const defaultOutputDirectory = (): string => join(homedir(), 'Documents', 'AiMo', 'Outputs');

export function contentHash(bytes: Uint8Array | string): string { return 'sha256:' + createHash('sha256').update(bytes).digest('hex'); }
export interface ArtifactInput { path: string; bytes: Buffer }
export interface ArtifactOutput { key: string; name: string; mediaType: string; kind: Artifact['kind']; bytes: Buffer; preview?: boolean }
export interface ArtifactPort {
  allocateOutput?(name: string, routerRunId: string): string;
  download(ref: ArtifactRef, submit: ExecutionSubmit, routerRunId: string): Promise<ArtifactInput>;
  upload(output: ArtifactOutput, submit: ExecutionSubmit, renewalCount?: number, signal?: AbortSignal): Promise<ArtifactRef>;
  outputFiles?(raw: Record<string, unknown>, routerRunId: string): Promise<ArtifactOutput[]>;
}

export async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  const declared = response.headers.get('content-length');
  if (declared && Number(declared) > limit) throw new ConnectorFailure('artifact_too_large', 'Artifact exceeds the configured transfer limit.');
  if (!response.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > limit) throw new ConnectorFailure('artifact_too_large', 'Artifact exceeds the configured transfer limit.');
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks);
}

/** 30s setup plus a 256 KiB/s transfer allowance, bounded to ten minutes. */
export const artifactTransferTimeoutMs = (bytes: number): number => Math.min(600_000, Math.max(60_000, 30_000 + Math.ceil(Math.max(0, Number.isFinite(bytes) ? bytes : 0) / 262_144) * 1000));

export class CloudArtifacts implements ArtifactPort {
  constructor(readonly baseUrl: string, readonly credential: string, readonly workspace: string, readonly journal: Journal, readonly maxBytes = 128 * 1024 * 1024, readonly fetcher: typeof fetch = fetch,
    readonly outputDirectory = join(workspace, 'outputs')) {
    secureUrl(baseUrl);
    privateDirectory(workspace);
  }
  /** No URL, tokens, bodies or exception messages are included in transport timing diagnostics. */
  onHttpTiming: (event: { kind: 'connector.http'; phase: 'response_headers'; method: string; durationMs: number; status?: number }) => void = event => {
    writeDiagnostic(JSON.stringify(event) + '\n');
  };
  private async timedFetch(input: URL, init: RequestInit): Promise<Response> {
    const started = performance.now();
    let status: number | undefined;
    try { const response = await this.fetcher(input, init); status = response.status; return response; }
    finally {
      try { this.onHttpTiming({ kind: 'connector.http', phase: 'response_headers', method: init.method ?? 'GET', durationMs: performance.now() - started, ...(status === undefined ? {} : { status }) }); }
      catch { /* Diagnostics cannot change replay or transfer behavior. */ }
    }
  }
  allocateOutput(name: string, routerRunId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.(?:gh|3dm)$/.test(name) || !/^[0-9a-f-]{36}$/i.test(routerRunId)) throw new ConnectorFailure('managed_output_invalid', 'Invalid managed output identity.');
    // A user-visible folder outside workspace retention; the run suffix keeps one execution's path stable across replay.
    const extension = extname(name);
    const path = confinedPath(privateDirectory(this.outputDirectory), name.slice(0, -extension.length) + '-' + routerRunId.slice(0, 8).toLowerCase() + extension);
    if (existsSync(path)) throw new ConnectorFailure('managed_output_exists', 'Managed save-as never overwrites an existing file.');
    return path;
  }
  async json<T>(path: string, method: string, body: unknown, schema: SchemaName, signal?: AbortSignal): Promise<T> {
    const response = await this.timedFetch(secureUrl(path, this.baseUrl), {
      method, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${this.credential}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      let failure: ApiError | undefined;
      try { failure = assertResponse<ApiError>('ApiError', parseJson((await boundedBody(response, 32_768)).toString('utf8'))); } catch { /* Keep arbitrary server error text out of diagnostics. */ }
      throw new ConnectorFailure(failure?.code ?? 'artifact_authorization_or_transfer_failed', 'Cloud rejected the artifact request; no host operation was retried.', failure?.category ?? (response.status === 401 || response.status === 403 ? 'auth' : 'storage'), failure?.traceId);
    }
    return assertResponse<T>(schema, parseJson((await boundedBody(response, 4 * 1024 * 1024)).toString('utf8')));
  }
  async download(ref: ArtifactRef, submit: ExecutionSubmit, routerRunId: string): Promise<ArtifactInput> {
    const metadata = await this.json<Artifact>(`/api/v1/artifacts/${encodeURIComponent(ref.artifactId)}?version=${ref.version}`, 'GET', undefined, 'Artifact');
    if (metadata.artifactId !== ref.artifactId || metadata.version !== ref.version || metadata.projectId !== submit.projectId || metadata.availability !== 'available') throw new ConnectorFailure('artifact_reference_invalid', 'Input artifact metadata does not match the authorized immutable reference.');
    // Renew the transfer authority once; pin the original immutable content throughout.
    for (let attempt = 0; attempt < 2; attempt++) {
      const ticket = await this.json<DownloadTicket>(`/api/v1/artifacts/${encodeURIComponent(ref.artifactId)}/download-ticket`, 'POST', { version: ref.version, purpose: 'execution_input' }, 'DownloadTicket');
      if (ticket.artifactRef.artifactId !== ref.artifactId || ticket.artifactRef.version !== ref.version) throw new ConnectorFailure('artifact_ticket_invalid', 'Artifact download ticket does not match the immutable input.');
      if (ticket.size > this.maxBytes) throw new ConnectorFailure('artifact_too_large', 'Input artifact exceeds the Connector transfer limit.');
      if (ticket.contentHash !== metadata.contentHash || ticket.size !== metadata.size) throw new ConnectorFailure('artifact_ticket_invalid', 'Download ticket disagrees with artifact metadata.');
      if (Date.parse(ticket.expiresAt) <= Date.now()) continue;
      const directory = privateDirectory(join(this.workspace, routerRunId));
      const extension = ['.gh', '.ghx', '.3dm', '.cs', '.py', '.txt', '.pdf', '.png', '.jpg', '.json'].includes(extname(metadata.name).toLowerCase()) ? extname(metadata.name).toLowerCase() : '.input';
      const filename = confinedPath(directory, createHash('sha256').update(ref.artifactId + ':' + ref.version).digest('hex') + extension);
      const response = await this.timedFetch(secureUrl(ticket.downloadUrl, this.baseUrl), { redirect: 'error', signal: AbortSignal.timeout(artifactTransferTimeoutMs(ticket.size)) });
      if (!response.ok) {
        let expired = false;
        try {
          const failure = assertResponse<ApiError>('ApiError', parseJson((await boundedBody(response, 32_768)).toString('utf8')));
          expired = [401, 410].includes(response.status) && failure.code === 'download_ticket_expired';
        } catch { /* Arbitrary errors do not authorize ticket renewal. */ }
        if (expired) continue;
        throw new ConnectorFailure('artifact_download_failed', 'Input artifact could not be downloaded.', 'storage');
      }
      const bytes = await boundedBody(response, Math.min(ticket.size, this.maxBytes));
      if (bytes.length !== ticket.size || contentHash(bytes) !== ticket.contentHash) throw new ConnectorFailure('artifact_integrity_mismatch', 'Artifact byte count or content hash does not match the immutable version.');
      writeFileSync(filename, bytes, { mode: 0o600 });
      // Recheck the persisted file, so disk and network identities cannot silently differ.
      if (contentHash(readFileSync(filename)) !== ticket.contentHash) throw new ConnectorFailure('artifact_storage_corrupt', 'Persisted input failed its integrity check.', 'storage');
      return { path: filename, bytes };
    }
    throw new ConnectorFailure('artifact_ticket_expired', 'Input transfer authorization expired after one renewal; no host operation was replayed.', 'auth');
  }
  async outputFiles(raw: Record<string, unknown>, routerRunId: string): Promise<ArtifactOutput[]> {
    const paths = new Set<string>();
    const collect = (value: unknown, depth: number): void => {
      if (!value || typeof value !== 'object' || depth > 64) return;
      for (const [key, child] of Object.entries(value)) {
        if (/^outputPath$/i.test(key) && typeof child === 'string' && child) paths.add(child);
        else collect(child, depth + 1);
      }
    };
    collect(raw, 0);
    const results: ArtifactOutput[] = [];
    for (const candidate of paths) {
      if (isNativeModel(candidate)) continue;
      // A response path is not authority to read arbitrary owner files.
      const path = confinedPath(privateDirectory(join(this.workspace, routerRunId)), candidate);
      if (!statSync(path).isFile() || statSync(path).size > this.maxBytes) throw new ConnectorFailure('output_file_invalid', 'Output file is unavailable or exceeds the transfer limit.', 'storage');
      const extension = extname(path).toLowerCase();
      const mediaType = extension === '.png' ? 'image/png' : extension === '.pdf' ? 'application/pdf' : 'application/octet-stream';
      results.push({ key: 'file-' + contentHash(candidate).slice(7), name: basename(path), mediaType, kind: extension === '.png' ? 'image' : extension === '.pdf' ? 'pdf' : ['.3dm', '.gh', '.ghx'].includes(extension) ? 'model' : 'file', bytes: readFileSync(path) });
    }
    return results;
  }
  async upload(output: ArtifactOutput, submit: ExecutionSubmit, renewalCount = 0, signal?: AbortSignal): Promise<ArtifactRef> {
    const open = () => {
      if (this.journal.get(submit.executionId)?.transferClosed) throw new ConnectorFailure('transfer_closed', 'Output transfer was explicitly closed; original local evidence is retained.', 'conflict');
      signal?.throwIfAborted();
    };
    open();
    if (output.bytes.length > this.maxBytes) throw new ConnectorFailure('artifact_too_large', 'Output artifact exceeds the Connector transfer limit.', 'storage');
    const state = this.journal.getUpload(submit.executionId, output.key);
    if (state.artifactRef) return assertContract<ArtifactRef>('ArtifactRef', { artifactId: state.artifactRef.artifactId, version: state.artifactRef.version });
    let ticket = state.ticket;
    if (!ticket) {
      ticket = await this.json<UploadTicket>(`/api/v1/projects/${encodeURIComponent(submit.projectId)}/uploads`, 'POST', {
        name: output.name, mediaType: output.mediaType, size: output.bytes.length, purpose: output.preview ? 'preview' : 'execution_output', kind: output.kind,
        sourceRunId: submit.runId, sourceExecutionId: submit.executionId, parentRefs: submit.inputBindings.map(binding => binding.artifactRef),
      }, 'UploadTicket', signal);
      open();
      this.journal.saveUpload(submit.executionId, output.key, { ticket });
    }
    // Completion is idempotent even after a lost response. Try it before replacing an expired ticket.
    const complete = async (): Promise<UploadCompleteResponse> => { open(); return this.json(`/api/v1/uploads/${encodeURIComponent(ticket!.uploadId)}/complete`, 'POST', { contentHash: contentHash(output.bytes), size: output.bytes.length }, 'UploadCompleteResponse', signal); };
    let completed: UploadCompleteResponse | undefined;
    if (Date.parse(ticket.expiresAt) <= Date.now()) {
      try { completed = await complete(); }
      catch (error) {
        open();
        if (error instanceof ConnectorFailure && error.code === 'upload_expired' && renewalCount < 1) {
          this.journal.saveUpload(submit.executionId, output.key, {});
          return this.upload(output, submit, renewalCount + 1, signal);
        }
        throw new ConnectorFailure('artifact_upload_expired', 'Output upload ticket cannot be recovered; the original result remains local.', 'storage');
      }
    } else {
      if (output.bytes.length > ticket.maxBytes) throw new ConnectorFailure('artifact_too_large', 'Output exceeds its upload ticket limit.', 'storage');
      const uploadUrl = secureUrl(ticket.uploadUrl, this.baseUrl);
      let response: Response;
      open();
      try {
        response = await this.timedFetch(uploadUrl, { method: 'PUT', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(artifactTransferTimeoutMs(output.bytes.length))]) : AbortSignal.timeout(artifactTransferTimeoutMs(output.bytes.length)), headers: { Authorization: `Bearer ${ticket.uploadToken}`, 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(output.bytes) });
      } catch {
        open();
        throw new ConnectorFailure('artifact_upload_failed', 'Output upload transport failed; the original host result remains in the journal.', 'storage');
      }
      open();
      if (!response.ok) {
        // The rejected body is the only place the service's own trace appears. Read it before
        // discarding the response, so a repeated failure can be crossed back to its cause.
        let traceId: string | undefined;
        try { traceId = assertResponse<ApiError>('ApiError', parseJson((await boundedBody(response, 32_768)).toString('utf8'))).traceId; }
        catch { await response.body?.cancel().catch(() => undefined); }
        try { completed = await complete(); }
        catch (error) {
          open();
          if (error instanceof ConnectorFailure && error.code === 'upload_expired' && renewalCount < 1) {
            this.journal.saveUpload(submit.executionId, output.key, {});
            return this.upload(output, submit, renewalCount + 1, signal);
          }
          throw new ConnectorFailure('artifact_upload_failed', `Output upload failed (HTTP ${response.status}${serviceTrace(traceId)}); the original host result remains in the journal.`, 'storage', traceId);
        }
      }
      completed ??= await complete();
    }
    open();
    if (completed.artifact.contentHash !== contentHash(output.bytes) || completed.artifact.size !== output.bytes.length || completed.artifact.sourceExecutionId !== submit.executionId || completed.artifact.sourceRunId !== submit.runId || completed.artifact.projectId !== submit.projectId || completed.artifact.availability !== 'available' || completed.artifactRef.artifactId !== completed.artifact.artifactId || completed.artifactRef.version !== completed.artifact.version) throw new ConnectorFailure('artifact_commit_mismatch', 'Cloud artifact commit does not match the original output.', 'storage');
    // Future response fields stay compatible, but cannot become unsupported fields on our next message.
    const artifactRef = assertContract<ArtifactRef>('ArtifactRef', { artifactId: completed.artifactRef.artifactId, version: completed.artifactRef.version });
    this.journal.saveUpload(submit.executionId, output.key, { ticket, artifactRef });
    return artifactRef;
  }
}
