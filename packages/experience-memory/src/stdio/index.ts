// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { MAX_FRAME, MemoryError } from '../contracts/index.js';

export type RpcHandler = (params: unknown, signal: AbortSignal) => Promise<unknown>;
type Frame = { version: 1; type: 'request' | 'response' | 'cancel'; id: string; method?: string; params?: unknown; deadline?: number; result?: unknown; error?: string };

/** Symmetric private-pipe RPC: either side can call registered port methods. */
export class JsonlPeer {
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: unknown) => void; cleanup(): void }>();
  private running = new Map<string, AbortController>();
  private handlers = new Map<string, RpcHandler>();
  private buffer = Buffer.alloc(0);
  private closed = false;
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly input: Readable, private readonly output: Writable) {
    input.on('data', this.receive);
    input.on('end', this.end);
    input.on('error', this.end);
    output.on('error', this.end);
  }
  handle(method: string, handler: RpcHandler): void {
    if (this.handlers.has(method)) throw new MemoryError('rpc_handler_duplicate'); this.handlers.set(method, handler);
  }
  async call<T>(method: string, params: unknown, timeoutMs = 30000, signal?: AbortSignal): Promise<T> {
    if (this.closed) throw new MemoryError('rpc_closed');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000 || !method || method.length > 100) throw new MemoryError('rpc_request_invalid');
    if (this.pending.size >= 128) throw new MemoryError('rpc_queue_full');
    signal?.throwIfAborted();
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const cancel = () => { const pending = this.pending.get(id); if (!pending) return; this.pending.delete(id); pending.cleanup(); reject(new MemoryError('rpc_cancelled')); void this.send({ version: 1, type: 'cancel', id }).catch(() => {}); };
      const timer = setTimeout(cancel, timeoutMs);
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); };
      this.pending.set(id, { resolve: value => resolve(value as T), reject, cleanup });
      signal?.addEventListener('abort', cancel, { once: true });
      void this.send({ version: 1, type: 'request', id, method, params, deadline: Date.now() + timeoutMs }).catch(error => {
        const p = this.pending.get(id); if (p) { this.pending.delete(id); cleanup(); reject(error); }
      });
    });
  }
  private send(frame: Frame): Promise<void> {
    if (this.closed) return Promise.reject(new MemoryError('rpc_closed'));
    const line = JSON.stringify(frame) + '\n';
    if (Buffer.byteLength(line) > MAX_FRAME) return Promise.reject(new MemoryError('rpc_frame_too_large'));
    const write = this.writes.then(() => new Promise<void>((resolve, reject) => {
      if (this.closed) { reject(new MemoryError('rpc_closed')); return; }
      this.output.write(line, error => error ? reject(error) : resolve());
    }));
    this.writes = write.catch(() => {}); return write;
  }
  private receive = (chunk: Buffer | string): void => {
    if (this.closed) return;
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    // Parse incrementally so multiple valid frames in one chunk are not treated as one giant frame.
    let offset = 0;
    while (offset < incoming.length) {
      const newline = incoming.indexOf(10, offset), end = newline < 0 ? incoming.length : newline;
      if (this.buffer.length + end - offset > MAX_FRAME) { this.close(new MemoryError('rpc_frame_too_large')); return; }
      this.buffer = Buffer.concat([this.buffer, incoming.subarray(offset, end)]);
      if (newline < 0) return;
      const line = this.buffer; this.buffer = Buffer.alloc(0); offset = newline + 1;
      let frame: Frame;
      try {
        frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
        if (!frame || frame.version !== 1 || typeof frame.id !== 'string' || !frame.id || frame.id.length > 128 || !['request', 'response', 'cancel'].includes(frame.type)) throw new MemoryError('rpc_protocol_invalid');
      } catch { this.close(new MemoryError('rpc_protocol_invalid')); return; }
      void this.dispatch(frame).catch(error => this.close(error));
    }
  };
  private async dispatch(frame: Frame): Promise<void> {
    if (frame.type === 'cancel') { this.running.get(frame.id)?.abort(); return; }
    if (frame.type === 'response') {
      const p = this.pending.get(frame.id); if (!p) return;
      this.pending.delete(frame.id); p.cleanup();
      if (frame.error) p.reject(new MemoryError(frame.error)); else p.resolve(frame.result); return;
    }
    const reply = (result?: unknown, error?: string) => this.send({ version: 1, type: 'response', id: frame.id, ...(error ? { error } : { result: result ?? null }) });
    if (typeof frame.method !== 'string' || typeof frame.deadline !== 'number' || !Number.isFinite(frame.deadline) || frame.deadline <= Date.now() || frame.deadline - Date.now() > 600000) { await reply(undefined, 'rpc_request_invalid'); return; }
    if (this.running.size >= 128 || this.running.has(frame.id)) { await reply(undefined, 'rpc_queue_full'); return; }
    const handler = this.handlers.get(frame.method); if (!handler) { await reply(undefined, 'rpc_method_unknown'); return; }
    const controller = new AbortController(); this.running.set(frame.id, controller);
    const timer = setTimeout(() => controller.abort(), Math.max(1, frame.deadline - Date.now()));
    try {
      const result = await handler(frame.params, controller.signal);
      if (controller.signal.aborted) await reply(undefined, 'rpc_cancelled');
      else { try { await reply(result); } catch (error) { if (error instanceof MemoryError && error.code === 'rpc_frame_too_large') await reply(undefined, error.code); else throw error; } }
    } catch (error) { if (!this.closed) await reply(undefined, error instanceof MemoryError ? error.code : 'rpc_handler_failed'); }
    finally { clearTimeout(timer); this.running.delete(frame.id); }
  }
  private end = (): void => { this.close(new MemoryError('rpc_disconnected')); };
  close(error: unknown = new MemoryError('rpc_closed')): void {
    if (this.closed) return; this.closed = true;
    this.input.off('data', this.receive); this.input.off('end', this.end); this.input.off('error', this.end); this.output.off('error', this.end);
    for (const p of this.pending.values()) { p.cleanup(); p.reject(error); } this.pending.clear();
    for (const c of this.running.values()) c.abort(); this.running.clear(); this.buffer = Buffer.alloc(0);
  }
}
