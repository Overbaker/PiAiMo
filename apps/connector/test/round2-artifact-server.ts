// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { assertContract } from '@aimo/contracts/executor';
import type { Artifact, UploadRequest, UploadTicket, UploadCompleteResponse } from '@aimo/contracts/executor';
import { contentHash } from '../src/artifacts.js';
import { deferred } from './helpers.js';

interface Uploaded { projectId: string; request: UploadRequest; ticket: UploadTicket; bytes?: Buffer; completed?: UploadCompleteResponse }
/** Contract-shaped HTTP artifact fixture with real sockets/bytes and a controlled upload stall. */
export class ArtifactHttpFixture {
  readonly token = 'fixture-device-credential';
  readonly records = new Map<string, Uploaded>();
  readonly largeStarted = deferred<void>();
  readonly largeGate = deferred<void>();
  blockLarge = false;
  completedLarge = false;
  puts = 0;
  readonly server = createServer((request, response) => { void this.handle(request, response).catch(error => { if (!response.headersSent) { response.writeHead(500); response.end(JSON.stringify({ message: String(error) })); } else response.destroy(); }); });
  baseUrl = '';
  async start(): Promise<this> { await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve)); const address = this.server.address(); if (!address || typeof address === 'string') throw new Error('Missing HTTP address'); this.baseUrl = `http://127.0.0.1:${address.port}`; return this; }
  readonly fetcher: typeof fetch = async (input, init) => { const url = new URL(String(input)); return fetch(this.baseUrl + url.pathname + url.search, init); };
  async close(): Promise<void> { this.largeGate.resolve(); this.server.closeAllConnections(); await new Promise<void>(resolve => this.server.close(() => resolve())); }
  private send(response: ServerResponse, value: unknown, schema: Parameters<typeof assertContract>[0], status = 200): void { assertContract(schema, value); response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); }
  private async body(request: IncomingMessage): Promise<Buffer> { const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks); }
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url!, this.baseUrl);
    if (request.method === 'POST' && /^\/api\/v1\/projects\/[^/]+\/uploads$/.test(url.pathname)) {
      if (request.headers.authorization !== 'Bearer ' + this.token) throw new Error('Wrong fixture device credential');
      const payload = assertContract<UploadRequest>('UploadRequest', JSON.parse((await this.body(request)).toString()));
      const uploadId = randomUUID(); const ticket: UploadTicket = { uploadId, maxBytes: payload.size, expiresAt: new Date(Date.now() + 60_000).toISOString(), uploadUrl: `/api/v1/uploads/${uploadId}/content`, uploadToken: randomUUID() };
      this.records.set(uploadId, { projectId: decodeURIComponent(url.pathname.split('/')[4]!), request: payload, ticket });
      this.send(response, ticket, 'UploadTicket', 201); return;
    }
    const match = /^\/api\/v1\/uploads\/([^/]+)\/(content|complete)$/.exec(url.pathname);
    const record = match && this.records.get(match[1]!);
    if (!match || !record) throw new Error('Unknown artifact fixture route');
    if (match[2] === 'content') {
      if (request.headers.authorization !== 'Bearer ' + record.ticket.uploadToken) throw new Error('Wrong fixture upload credential');
      this.puts++;
      if (this.blockLarge && record.request.size >= 8 * 1024 * 1024) { this.largeStarted.resolve(); await this.largeGate.promise; }
      record.bytes = await this.body(request);
      if (record.bytes.length !== record.request.size) throw new Error('Wrong upload bytes');
      if (record.request.size >= 8 * 1024 * 1024) this.completedLarge = true;
      this.send(response, { uploadId: record.ticket.uploadId, receivedBytes: record.bytes.length }, 'UploadContentReceipt'); return;
    }
    if (request.headers.authorization !== 'Bearer ' + this.token) throw new Error('Wrong completion credential');
    const payload = JSON.parse((await this.body(request)).toString()) as { size: number; contentHash: string };
    if (!record.bytes || record.bytes.length !== payload.size || contentHash(record.bytes) !== payload.contentHash) throw new Error('Artifact integrity mismatch');
    if (!record.completed) {
      const artifact: Artifact = { artifactId: record.ticket.uploadId, version: 1, projectId: record.projectId, name: record.request.name, mediaType: record.request.mediaType, kind: record.request.kind, size: payload.size, contentHash: payload.contentHash, availability: 'available', origin: 'generated', sourceRunId: record.request.sourceRunId!, sourceExecutionId: record.request.sourceExecutionId!, previewRefs: [], parentRefs: record.request.parentRefs, createdAt: new Date().toISOString() };
      record.completed = { artifactRef: { artifactId: artifact.artifactId, version: artifact.version }, artifact };
    }
    this.send(response, record.completed, 'UploadCompleteResponse');
  }
}
