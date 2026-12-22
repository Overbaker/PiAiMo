// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Offline Tripo v3 stand-in: a real local HTTP server replaying response shapes recorded from the live API
 * (test/fixtures/tripo-v3-recorded.json). No request ever leaves the machine. Shared by package, Cloud and e2e tests.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { MeshData } from '../../src/core/mesh.js';

const recorded = JSON.parse(readFileSync(new URL('../fixtures/tripo-v3-recorded.json', import.meta.url), 'utf8')) as { exchanges: Record<string, { status: number; responseBody: any }> };
export const FAKE_TRIPO_KEY = 'fake-tripo-key-for-offline-tests';
/** An uploaded image containing these bytes is refused on submission like a content-policy violation (code 2008). */
export const FAKE_TRIPO_REFUSE_MARKER = 'AIMO-FAKE-TRIPO-REFUSE-2008';
/** An uploaded image containing these bytes stays `running` for FAKE_TRIPO_SLOW_POLLS polls (e2e: watch the placeholder, reload). */
export const FAKE_TRIPO_SLOW_MARKER = 'AIMO-FAKE-TRIPO-SLOW';
export const FAKE_TRIPO_SLOW_POLLS = 40;
export interface FakeReply { status: number; body: unknown; headers?: Record<string, string> }
export interface FakeTripoRequest { method: string; path: string; authorization: string | undefined; contentType: string | undefined; body: Buffer }
export interface FakeTripoOptions {
  /** Polls answered `running` before the terminal status. */
  pollsBeforeDone?: number;
  finalStatus?: 'success' | 'failed' | 'banned' | 'expired' | 'cancelled';
  glb?: Uint8Array;
  servedModel?: string;
}
export class FakeTripo {
  readonly requests: FakeTripoRequest[] = [];
  /** Queued one-shot replies for submissions (POST /generation/*) and task queries, consumed in order. */
  readonly submitReplies: FakeReply[] = [];
  readonly queryReplies: FakeReply[] = [];
  readonly uploadReplies: FakeReply[] = [];
  downloadStatus = 200;
  /** Resolves pending task queries only when released (simulates a slow provider / crash window). */
  hold?: Promise<void>;
  submissions = 0;
  private tasks = new Map<string, { type: string; polls: number; input: Record<string, unknown>; pollsBeforeDone?: number }>();
  private server?: Server;
  constructor(readonly options: FakeTripoOptions = {}) {}
  get baseUrl(): string { return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}/v3`; }
  async start(): Promise<this> {
    this.server = createServer((req, res) => { void this.handle(req).then(r => {
      res.writeHead(r.status, { 'content-type': r.binary ? 'binary/octet-stream' : 'application/json', ...(r.headers ?? {}) }); res.end(r.binary ?? JSON.stringify(r.body));
    }); });
    await new Promise<void>(ok => this.server!.listen(0, '127.0.0.1', ok)); return this;
  }
  async close(): Promise<void> { await new Promise<void>(ok => this.server ? this.server.close(() => ok()) : ok()); }
  paidSubmissions(): number { return this.requests.filter(r => r.method === 'POST' && r.path.startsWith('/v3/generation/')).length; }
  private async handle(req: IncomingMessage): Promise<{ status: number; body?: unknown; binary?: Buffer; headers?: Record<string, string> }> {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const path = (req.url ?? '').split('?')[0]!, request = { method: req.method!, path, authorization: req.headers.authorization, contentType: req.headers['content-type'], body: Buffer.concat(chunks) };
    this.requests.push(request);
    if (path.startsWith('/cdn/')) {
      if (this.downloadStatus !== 200) return { status: this.downloadStatus, body: { error: 'download' } };
      return { status: 200, binary: Buffer.from(this.options.glb ?? sampleGlb()) };
    }
    if (request.authorization !== 'Bearer ' + FAKE_TRIPO_KEY) return { status: 401, body: recorded.exchanges[request.authorization ? 'invalidKey' : 'missingAuth']!.responseBody };
    if (path === '/v3/account/balance') return { status: 200, body: recorded.exchanges.balance!.responseBody };
    if (req.method === 'POST' && path === '/v3/files') {
      const reply = this.uploadReplies.shift(); if (reply) return { status: reply.status, body: reply.body, ...(reply.headers ? { headers: reply.headers } : {}) };
      if (request.body.includes(FAKE_TRIPO_REFUSE_MARKER)) return { status: 200, body: { code: 0, data: { file_token: 'file_refuse' } } };
      if (request.body.includes(FAKE_TRIPO_SLOW_MARKER)) return { status: 200, body: { code: 0, data: { file_token: 'file_slow' } } };
      return { status: 200, body: recorded.exchanges.upload!.responseBody };
    }
    const generation = /^\/v3\/generation\/(text|image)-to-model$/.exec(path);
    if (req.method === 'POST' && generation) {
      const reply = this.submitReplies.shift(); if (reply) return { status: reply.status, body: reply.body, ...(reply.headers ? { headers: reply.headers } : {}) };
      if (JSON.parse(request.body.toString('utf8')).input === 'file_refuse') return { status: 400, body: { code: 2008, status: 'error', message: 'Content policy violation', suggestion: 'Modify the input content' } };
      const id = `fixture-task-${++this.submissions}`, type = generation[1] + '_to_model';
      const input = JSON.parse(request.body.toString('utf8'));
      this.tasks.set(id, { type, polls: 0, input, ...(JSON.stringify(input).includes('file_slow') ? { pollsBeforeDone: FAKE_TRIPO_SLOW_POLLS } : {}) });
      const shape = structuredClone(recorded.exchanges[type === 'image_to_model' ? 'imageSubmit' : 'textSubmit']!.responseBody); shape.data.task_id = id;
      return { status: 200, body: shape };
    }
    const query = /^\/v3\/tasks\/([^/]+)$/.exec(path);
    if (req.method === 'GET' && query) {
      if (this.hold) await this.hold;
      const reply = this.queryReplies.shift(); if (reply) return { status: reply.status, body: reply.body, ...(reply.headers ? { headers: reply.headers } : {}) };
      const id = decodeURIComponent(query[1]!), task = this.tasks.get(id);
      if (!task) return { status: 404, body: recorded.exchanges.taskNotFound!.responseBody };
      const done = task.polls++ >= (task.pollsBeforeDone ?? this.options.pollsBeforeDone ?? 1);
      const key = task.type === 'image_to_model' ? (done ? 'imageSuccess' : 'imageRunning') : (done ? 'textSuccess' : 'imageRunning');
      const shape = structuredClone(recorded.exchanges[key]!.responseBody);
      Object.assign(shape.data, { task_id: id, type: task.type });
      shape.data.input = { ...shape.data.input, model_version: this.options.servedModel ?? task.input.model, face_limit: task.input.face_limit };
      if (done) {
        const status = this.options.finalStatus ?? 'success'; shape.data.status = status;
        if (status === 'success') shape.data.output = { model_url: this.baseUrl.replace('/v3', '') + `/cdn/${id}.glb?Signature=fixture`, rendered_image_url: this.baseUrl.replace('/v3', '') + `/cdn/${id}.webp` };
        else { delete shape.data.output; delete shape.data.credits_consumed; if (status === 'failed') Object.assign(shape.data, { error_code: 1000, error_message: 'fixture failure' }); }
      }
      return { status: 200, body: shape };
    }
    return { status: 404, body: { code: 2001, message: 'not found' } };
  }
}

/**
 * A GLB like a provider export: Y-up, a node transform, uint16 indices and vertices split at seams (unwelded).
 * The default is a 2 x 1 x 3 (x, y-up, z) box translated by +1 along glTF Y.
 */
export function sampleGlb(mesh: MeshData = splitBox(), translation: [number, number, number] = [0, 1, 0]): Uint8Array {
  const positions = new Float32Array(mesh.positions), indices = new Uint16Array(mesh.indices);
  const indexBytes = indices.byteLength + (4 - indices.byteLength % 4) % 4, bin = new Uint8Array(positions.byteLength + indexBytes);
  bin.set(new Uint8Array(positions.buffer), 0); bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0', generator: 'https://tripo3d.ai' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'root', translation, children: [1] }, { mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }], buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }, { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3' }, { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' }] }));
  const jsonPad = (4 - json.length % 4) % 4, total = 12 + 8 + json.length + jsonPad + 8 + bin.length, out = new Uint8Array(total), view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, total, true);
  view.setUint32(12, json.length + jsonPad, true); view.setUint32(16, 0x4e4f534a, true); out.set(json, 20); out.fill(0x20, 20 + json.length, 20 + json.length + jsonPad);
  const at = 20 + json.length + jsonPad; view.setUint32(at, bin.length, true); view.setUint32(at + 4, 0x004e4942, true); out.set(bin, at + 8);
  return out;
}
/** Box with every triangle owning its own three vertices (36 vertices, 12 triangles). */
export function splitBox(): MeshData {
  const c = (x: number, y: number, z: number) => [x ? 1 : -1, y ? 0.5 : -0.5, z ? 1.5 : -1.5];
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const corner = (i: number) => c(i & 1, (i >> 1) & 1, (i >> 2) & 1), positions: number[] = [], indices: number[] = [];
  for (const [a, b, d, e] of quads) for (const tri of [[a, b, d], [a, d, e]]) for (const v of tri) { indices.push(positions.length / 3); positions.push(...corner(v!)); }
  return { positions, indices };
}
