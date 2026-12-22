// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/// <reference types="node" />
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HybridError, requireThat, type ComputePort, type Json } from '../core/contracts.js';
import { canonical } from '../core/validation.js';

export interface ComputeRunnerOptions {
  /** Directory under which each job gets a private scratch directory that is always removed afterwards. */
  workRoot: string;
  /** CPU admission: concurrently running isolated processes (each single-threaded). */
  maxConcurrent?: number;
  /** Jobs allowed to wait for a slot; beyond this submissions are rejected instead of queuing without bound. */
  maxQueue?: number;
  timeoutMs?: number;
  /** V8 old-space cap per process. */
  maxMemoryMb?: number;
  /** Scheduling niceness applied to each child (0-19); keeps the Cloud event loop and host work responsive. */
  niceness?: number;
  /** Enables `selftest.*` operations used by fault-injection tests. */
  allowTestOperations?: boolean;
}
export interface ComputeEvent { operation: string; pid: number; startedAt: number; endedAt: number; outcome: 'succeeded' | 'failed' | 'cancelled' | 'timeout'; scratch: string; }
const MAX_INPUT = 32 * 1024 * 1024;

/**
 * Managed isolated compute: every operation runs in a separate low-priority Node process with a memory cap, bounded
 * CPU admission, a wall-clock timeout, cancellation by process kill and guaranteed scratch cleanup. Results are
 * returned through IPC; the caller never polls, and an ordinary job needs no language model to stay alive.
 */
export class ManagedComputeRunner implements ComputePort {
  private running = 0;
  private readonly waiting: { start: () => void; reject: (error: Error) => void; signal: AbortSignal }[] = [];
  private readonly children = new Set<ChildProcess>();
  readonly events: ComputeEvent[] = [];
  private readonly options: Required<ComputeRunnerOptions>;
  private closed = false;
  constructor(options: ComputeRunnerOptions) {
    this.options = { maxConcurrent: 1, maxQueue: 8, timeoutMs: 120_000, maxMemoryMb: 256, niceness: 10, allowTestOperations: false, ...options };
    const o = this.options;
    requireThat(Number.isInteger(o.maxConcurrent) && o.maxConcurrent >= 1 && o.maxConcurrent <= 16 && Number.isInteger(o.maxQueue) && o.maxQueue >= 0, 'invalid_compute_admission');
    requireThat(o.timeoutMs > 0 && o.maxMemoryMb >= 32 && o.maxMemoryMb <= 4096 && o.niceness >= 0 && o.niceness <= 19, 'invalid_compute_limits');
    mkdirSync(o.workRoot, { recursive: true, mode: 0o700 });
  }
  stats() { return { running: this.running, queued: this.waiting.length, children: this.children.size }; }
  async execute(operation: string, input: Json, signal: AbortSignal): Promise<Json> {
    requireThat(!this.closed, 'compute_runner_closed'); signal.throwIfAborted();
    requireThat(/^[a-z][a-z0-9.-]{0,63}$/.test(operation), 'compute_operation_invalid');
    requireThat(canonical(input).length <= MAX_INPUT, 'compute_input_too_large');
    await this.admit(signal);
    try { return await this.spawn(operation, input, signal); }
    finally { this.running--; this.next(); }
  }
  /** Cancels waiting jobs and kills running ones; used at shutdown or when the feature is disabled. */
  close(): void {
    this.closed = true;
    for (const w of this.waiting.splice(0)) w.reject(new HybridError('compute_runner_closed'));
    for (const child of this.children) child.kill('SIGKILL');
  }
  private admit(signal: AbortSignal): Promise<void> {
    if (this.running < this.options.maxConcurrent) { this.running++; return Promise.resolve(); }
    if (this.waiting.length >= this.options.maxQueue) throw new HybridError('compute_admission_rejected', `${this.running} running, ${this.waiting.length} queued`);
    return new Promise((resolve, reject) => {
      const entry = { start: () => { signal.removeEventListener('abort', onAbort); this.running++; resolve(); }, reject, signal };
      const onAbort = () => { const i = this.waiting.indexOf(entry); if (i >= 0) this.waiting.splice(i, 1); reject(new HybridError('compute_cancelled')); };
      signal.addEventListener('abort', onAbort, { once: true }); this.waiting.push(entry);
    });
  }
  private next(): void { const w = this.waiting.shift(); if (w) w.start(); }
  private spawn(operation: string, input: Json, signal: AbortSignal): Promise<Json> {
    const scratch = mkdtempSync(join(this.options.workRoot, 'job-'));
    const ts = import.meta.url.endsWith('.ts'), entry = fileURLToPath(new URL(ts ? './compute-child.ts' : './compute-child.js', import.meta.url));
    // Keep only module loader flags (for example tsx in development); never inherit test-runner or inspector flags.
    const loader: string[] = [];
    for (let i = 0; i < process.execArgv.length; i++) {
      const a = process.execArgv[i];
      if (a === '--import' || a === '--loader') { loader.push(a, process.execArgv[i + 1]); i++; }
      else if (a.startsWith('--import=') || a.startsWith('--loader=')) loader.push(a);
    }
    const child = fork(entry, [], { execArgv: [...loader, `--max-old-space-size=${this.options.maxMemoryMb}`], cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? '', AIMO_COMPUTE_SCRATCH: scratch, AIMO_COMPUTE_TEST_OPS: this.options.allowTestOperations ? '1' : '0' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json' });
    this.children.add(child);
    if (child.pid) try { setPriority(child.pid, this.options.niceness); } catch { /* best effort: priority is advisory */ }
    const startedAt = Date.now();
    return new Promise<Json>((resolve, reject) => {
      let settled = false, stderr = '';
      child.stderr?.on('data', chunk => { if (stderr.length < 4096) stderr += String(chunk); });
      const finish = (outcome: ComputeEvent['outcome'], error?: Error, value?: Json) => {
        if (settled) return; settled = true;
        clearTimeout(timer); signal.removeEventListener('abort', onAbort);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        this.children.delete(child);
        rmSync(scratch, { recursive: true, force: true });
        this.events.push({ operation, pid: child.pid ?? -1, startedAt, endedAt: Date.now(), outcome, scratch });
        if (error) reject(error); else resolve(value as Json);
      };
      const onAbort = () => finish('cancelled', new HybridError('compute_cancelled'));
      const timer = setTimeout(() => finish('timeout', new HybridError('compute_timeout')), this.options.timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      child.on('message', (message: { ok: boolean; output?: Json; code?: string; detail?: string }) => {
        if (message.ok) finish('succeeded', undefined, message.output as Json);
        else finish('failed', new HybridError(message.code ?? 'compute_failed', message.detail));
      });
      child.on('exit', (code, sig) => finish('failed', new HybridError('compute_process_exited', `${code ?? sig} ${stderr.slice(0, 512)}`)));
      child.on('error', error => finish('failed', new HybridError('compute_process_error', error.message)));
      child.send({ operation, input });
    });
  }
}
/** True when no scratch directory of a finished job remains. */
export function scratchRemoved(event: ComputeEvent): boolean { return !existsSync(event.scratch); }
