// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { id } from '../store.js';

export interface KnowledgeProcessOptions { python: string; script?: string; database: string; model: string; revision: string; dimension: number; cache: string; timeoutMs?: number; }
export class KnowledgeProcessError extends Error { constructor(readonly code: string) { super(code); } }

/** One bounded private stream, never one Python/model load per retrieval. */
export class KnowledgeProcess {
  private process?: ChildProcessWithoutNullStreams;
  private pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private stopped = false;
  private closing?: Promise<void>;
  constructor(readonly options: KnowledgeProcessOptions) {}
  request<T>(action: string, payload: unknown): Promise<T> {
    if (this.stopped) return Promise.reject(new KnowledgeProcessError('knowledge_stopped'));
    if (this.pending.size >= 64) return Promise.reject(new KnowledgeProcessError('knowledge_queue_full'));
    const key = id(); const line = Buffer.from(JSON.stringify({ id: key, action, payload }) + '\n');
    if (line.length > 5 * 1024 * 1024) return Promise.reject(new KnowledgeProcessError('knowledge_request_too_large'));
    const child = this.start();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(key); reject(new KnowledgeProcessError('knowledge_timeout')); }, this.options.timeoutMs ?? 120_000);
      this.pending.set(key, { resolve: value => resolve(value as T), reject, timer });
      child.stdin.write(line, error => { if (error) this.retire(child, new KnowledgeProcessError('knowledge_backend_unavailable'), true); });
    });
  }
  private start(): ChildProcessWithoutNullStreams {
    if (this.process) return this.process;
    const options = this.options;
    const child = spawn(options.python, [options.script ?? resolve(import.meta.dirname, '../../../../services/knowledge/worker.py'), '--database', options.database, '--model', options.model, '--revision', options.revision, '--dimension', String(options.dimension), '--cache', options.cache], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1', HF_HUB_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false', OMP_NUM_THREADS: '2' } });
    this.process = child; let buffer = Buffer.alloc(0);
    child.stderr.on('data', () => {}); // Provider/model paths never become public error messages.
    child.once('error', () => this.retire(child, new KnowledgeProcessError('knowledge_backend_unavailable')));
    child.once('exit', () => this.retire(child, new KnowledgeProcessError('knowledge_backend_unavailable')));
    child.stdin.on('error', () => this.retire(child, new KnowledgeProcessError('knowledge_backend_unavailable'), true));
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.process !== child) return;
      buffer = Buffer.concat([buffer, chunk]);
      let end: number;
      while ((end = buffer.indexOf(10)) >= 0) {
        const line = buffer.subarray(0, end); buffer = buffer.subarray(end + 1);
        if (line.length > 5 * 1024 * 1024) { this.retire(child, new KnowledgeProcessError('knowledge_protocol_invalid'), true); return; }
        try {
          const response = JSON.parse(line.toString('utf8'));
          if (typeof response.id !== 'string') throw new Error('missing response id');
          const pending = this.pending.get(response.id); if (!pending) continue;
          this.pending.delete(response.id); clearTimeout(pending.timer);
          if (response.error) pending.reject(new KnowledgeProcessError(/^[a-z_]+$/.test(response.error) ? response.error : 'knowledge_backend_unavailable'));
          else pending.resolve(response.result);
        } catch { this.retire(child, new KnowledgeProcessError('knowledge_protocol_invalid'), true); return; }
      }
      if (buffer.length > 5 * 1024 * 1024) this.retire(child, new KnowledgeProcessError('knowledge_protocol_invalid'), true);
    });
    return child;
  }
  private retire(child: ChildProcessWithoutNullStreams, error: Error, kill = false): void {
    if (this.process !== child) return;
    this.process = undefined; this.fail(error);
    if (kill && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  private fail(error: Error): void { for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); } this.pending.clear(); }
  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true; this.fail(new KnowledgeProcessError('knowledge_stopped'));
    const child = this.process;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    this.closing = new Promise<void>(resolveClose => {
      let terminate: ReturnType<typeof setTimeout> | undefined; let force: ReturnType<typeof setTimeout> | undefined;
      const finished = () => { if (terminate) clearTimeout(terminate); if (force) clearTimeout(force); resolveClose(); };
      child.once('exit', finished); child.once('error', finished);
      child.stdin.end();
      terminate = setTimeout(() => child.kill('SIGTERM'), 5_000); terminate.unref();
      force = setTimeout(() => child.kill('SIGKILL'), 10_000); force.unref();
    });
    return this.closing;
  }
}
