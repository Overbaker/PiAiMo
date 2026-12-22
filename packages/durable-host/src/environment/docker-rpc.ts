// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { StringDecoder } from 'node:string_decoder';
import type { Context } from '@earendil-works/chord';
import { FileError, type Result, type FileSystem, type FileChange } from '@earendil-works/pi-durable/env';
import { dockerFileServer } from './docker-rpc-server.js';

export interface DockerCommandOptions {
  fileService?: boolean;
  stdin?: string | AsyncIterable<Uint8Array>;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStdout?(chunk: Uint8Array): void;
  onStderr?(chunk: Uint8Array): void;
}
export interface DockerCommandResult { exitCode: number | null; stdout: Uint8Array; stderr: Uint8Array; timedOut: boolean }
export interface DockerCommandPort {
  beforeFileOperation?(id: string): Promise<void>;
  exec(id: string, argv: string[], options?: DockerCommandOptions): Promise<DockerCommandResult>;
}

class InputQueue implements AsyncIterable<Uint8Array> {
  private pending: Uint8Array[] = [];
  private changed?: () => void;
  private ended = false;
  push(value: unknown): void {
    this.pending.push(Buffer.from(JSON.stringify(value, (_key, item: unknown) =>
      item instanceof Uint8Array ? { bytes: Buffer.from(item).toString('base64') } : item) + '\n'));
    this.changed?.();
  }
  close(): void { this.ended = true; this.changed?.(); }
  async *[Symbol.asyncIterator]() {
    while (!this.ended || this.pending.length) {
      const next = this.pending.shift();
      if (next) yield next;
      else await new Promise<void>(resolve => { this.changed = resolve; });
    }
  }
}

export class DockerFileRpc {
  private readonly input = new InputQueue();
  private readonly abort = new AbortController();
  private readonly pending = new Map<number, (value: unknown) => void>();
  private readonly watches = new Map<number, (change: FileChange) => void>();
  private readonly handles = new Set<number>();
  private idle?: NodeJS.Timeout;
  private notified = false;
  private sequence = 0;
  private buffer = '';
  private readonly decoder = new StringDecoder('utf8');
  private stopped = false;
  private running?: Promise<void>;

  constructor(private readonly port: DockerCommandPort, private readonly id: string, private readonly onClosed: () => void = () => {}) {}

  get closed(): boolean { return this.stopped; }

  private start(): void {
    this.running ??= this.port.exec(this.id, ['/usr/local/bin/node', '--input-type=module', '-e', dockerFileServer], {
      fileService: true, stdin: this.input, signal: this.abort.signal, timeoutMs: 24 * 60 * 60_000,
      onStdout: chunk => {
        this.buffer += this.decoder.write(Buffer.from(chunk));
        if (Buffer.byteLength(this.buffer) > 32 * 1024 * 1024) { this.abort.abort(new Error('File response exceeds 32 MiB')); return; }
        let newline: number;
        while ((newline = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, newline);
          this.buffer = this.buffer.slice(newline + 1);
          try {
            const message = JSON.parse(line, (_key, item: unknown) => {
              if (item && typeof item === 'object' && 'bytes' in item) return Buffer.from(String(item.bytes), 'base64');
              return item;
            }) as { id?: number; result?: unknown; watch?: number; change: FileChange };
            if (message.watch !== undefined) this.watches.get(message.watch)?.(message.change);
            if (message.id !== undefined) { this.pending.get(message.id)?.(message.result); this.pending.delete(message.id); }
          } catch { this.abort.abort(new Error('Invalid file response')); }
        }
      },
    }).then(result => {
      if (!this.stopped && result.exitCode !== 0) this.fail('Container file service ended unexpectedly');
    }, error => this.fail(String(error))).finally(() => this.fail('Container file service is closed'));
  }

  private fail(message: string): void {
    this.stopped = true;
    if (this.idle) clearTimeout(this.idle);
    if (!this.notified) { this.notified = true; this.onClosed(); }
    this.input.close();
    for (const resolve of this.pending.values()) resolve({ ok: false, error: new FileError('unknown', message) });
    this.pending.clear();
    for (const onChange of this.watches.values()) {
      try { onChange({ kind: 'failed', error: new FileError('unknown', message) }); } catch {}
    }
    this.watches.clear();
  }

  async call<T>(method: string, args: unknown[], context: Context, handle?: number, onChange?: (change: FileChange) => void): Promise<Result<T, FileError>> {
    if (this.stopped || context.abortSignal?.aborted) return { ok: false, error: new FileError('aborted', 'File service is closed or aborted') };
    try { await this.port.beforeFileOperation?.(this.id); }
    catch (error) { return { ok: false, error: new FileError('permission_denied', String(error)) }; }
    if (this.stopped || context.abortSignal?.aborted) return { ok: false, error: new FileError('aborted', 'File operation aborted') };
    if (this.idle) clearTimeout(this.idle);
    this.start();
    const id = ++this.sequence;
    if (onChange) this.watches.set(id, onChange);
    const aborted = () => {
      this.abort.abort(context.abortSignal?.reason);
      this.pending.get(id)?.({ ok: false, error: new FileError('aborted', 'File operation aborted') });
      this.pending.delete(id);
    };
    context.abortSignal?.addEventListener('abort', aborted, { once: true });
    const timeout = setTimeout(aborted, 120_000);
    timeout.unref();
    const result = await new Promise<Result<T, FileError>>(resolve => {
      this.pending.set(id, value => resolve(value as Result<T, FileError>));
      this.input.push({ id, method, args, handle });
    });
    clearTimeout(timeout);
    context.abortSignal?.removeEventListener('abort', aborted);
    if (handle !== undefined && (method === 'close' || method === 'stop')) { this.handles.delete(handle); this.watches.delete(handle); }
    if (result.ok && result.value && typeof result.value === 'object' && 'handle' in result.value) this.handles.add(Number(result.value.handle));
    if (!result.ok) this.watches.delete(id);
    if (!this.pending.size && !this.handles.size && !this.watches.size && !this.stopped) {
      this.idle = setTimeout(() => { void this.close(); }, 30_000);
      this.idle.unref();
    }
    if (!result.ok) {
      this.watches.delete(id);
      return { ok: false, error: new FileError(result.error.code ?? 'unknown', result.error.message) };
    }
    return result;
  }

  files(): FileSystem {
    return new Proxy({ id: this.id, cwd: '/project' } as FileSystem, {
      get: (target, name: keyof FileSystem) => {
        if (name === 'id' || name === 'cwd') return target[name];
        if (name === 'cleanup') return () => this.close();
        return async (...args: unknown[]) => {
          const context = args.pop() as Context;
          const callback = name === 'watch' ? args.pop() as (change: FileChange) => void : undefined;
          const result = await this.call<{ handle: number; mode?: string }>(name, args, context, undefined, callback);
          if (!result.ok || !['openBinaryReader', 'openTextLineReader', 'openDirReader', 'watch'].includes(name)) return result;
          const { handle, mode } = result.value;
          return { ok: true, value: new Proxy({ mode }, { get: (value, method: string) => {
            if (method === 'mode') return value.mode;
            if (!['read', 'readLine', 'scanLines', 'info', 'next', 'close', 'stop'].includes(method)) return undefined;
            return async (...arguments_: unknown[]) => {
              const ctx = arguments_.pop() as Context;
              const response = await this.call(method, arguments_, ctx, handle);
              if (method === 'close' || method === 'stop') { this.watches.delete(handle); return; }
              return response;
            };
          } }) };
        };
      },
    });
  }

  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.input.close();
    this.abort.abort();
    if (this.idle) clearTimeout(this.idle);
    await this.running;
    if (!this.notified) { this.notified = true; this.onClosed(); }
  }
}
