// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonlPeer } from '@aimo/experience-memory/stdio';

export type CandidateValidationState = 'compiled' | 'errors' | 'not_run';
export interface CandidateDiagnostic { line: number; column: number; code: string; message: string; severity: 'error' | 'warning' }
export interface CandidateValidation {
  validation: CandidateValidationState;
  diagnostics: CandidateDiagnostic[];
  reason?: string;
  /** File name → version of every reference the check compiled against; empty when the check did not run. */
  references: Record<string, string>;
  hostVersion: 'unknown';
}
export interface CompileSidecarOptions {
  /** Path to AiMo.Compile.Service.dll inside the release. */
  service: string;
  /** Directory holding RhinoCommon.dll, Rhino.UI.dll, Eto.dll and the script base chain. */
  references: string;
  dotnet?: string;
  deadlineMs?: number;
  maxSourceBytes?: number;
  /** When set, no process is started and every check reports not_run with this reason. */
  disabled?: string;
}

const notRun = (reason: string): CandidateValidation => ({ validation: 'not_run', diagnostics: [], reason, references: {}, hostVersion: 'unknown' });

/**
 * A resident compile check for worker candidates. It says `compiled`, `errors` or `not_run` and never
 * anything stronger: a check that could not run is reported as exactly that, so a missing sidecar leaves
 * candidates in the state they had before the check existed.
 *
 * The process is started lazily (its reference metadata costs ~1.3 s and ~300 MB once) and restarted
 * after two consecutive deadline misses. Every call is bounded by a deadline and a source size cap.
 */
export class CompileSidecar {
  private child?: ChildProcess;
  private peer?: JsonlPeer;
  private starting?: Promise<JsonlPeer | undefined>;
  private consecutiveTimeouts = 0;
  private closing = false;
  /** Lanes the running service advertised on ping; a service that predates the field only knows CSharpCode. */
  private lanes: string[] = ['CSharpCode'];
  readonly deadlineMs: number;
  readonly maxSourceBytes: number;
  constructor(private readonly options: CompileSidecarOptions) {
    this.deadlineMs = options.deadlineMs ?? 5000;
    this.maxSourceBytes = options.maxSourceBytes ?? 262144;
  }
  /**
   * Which host lanes this client can ask about; anything else is reported as not run, not as compiled.
   * GhCode is checked only when the running service also advertises it (it needs the release's
   * Grasshopper reference set): an older service would compile GhCode against Rhino references and
   * invent faults, so it is never asked.
   */
  static supportsLane(lane: string | undefined): boolean { return lane === 'CSharpCode' || lane === 'GhCode'; }

  async compile(source: string, lane: string | undefined): Promise<CandidateValidation> {
    if (this.options.disabled) return notRun(this.options.disabled);
    if (!CompileSidecar.supportsLane(lane)) return notRun(lane ? 'lane_not_supported:' + lane : 'lane_unknown');
    if (Buffer.byteLength(source, 'utf8') > this.maxSourceBytes) return notRun('source_too_large');
    const peer = await this.ensure();
    if (!peer) return notRun('sidecar_unavailable');
    if (!this.lanes.includes(lane!)) return notRun('lane_not_supported:' + lane);
    try {
      const result = await peer.call<Partial<CandidateValidation>>('compile', { source, lane }, this.deadlineMs);
      this.consecutiveTimeouts = 0;
      return this.normalize(result);
    } catch (error) {
      const code = (error as { code?: string } | undefined)?.code ?? (error instanceof Error ? error.message : String(error));
      if (code === 'rpc_cancelled') {
        // A deadline miss. One may be a cold start under load; two in a row means the process is stuck.
        if (++this.consecutiveTimeouts >= 2) this.retire();
        return notRun('sidecar_timeout');
      }
      this.retire();
      return notRun('sidecar_failed:' + String(code).slice(0, 64));
    }
  }
  async ping(): Promise<{ ready: boolean; references: Record<string, string>; rssMb: number } | undefined> {
    const peer = await this.ensure(); if (!peer) return undefined;
    try { return await peer.call('ping', {}, this.deadlineMs); } catch { this.retire(); return undefined; }
  }
  close(): void { this.closing = true; this.retire(); }

  private normalize(raw: Partial<CandidateValidation>): CandidateValidation {
    const validation: CandidateValidationState = raw.validation === 'compiled' || raw.validation === 'errors' ? raw.validation : 'not_run';
    const diagnostics = Array.isArray(raw.diagnostics) ? raw.diagnostics.slice(0, 64).map(d => ({
      line: Number(d.line) || 0, column: Number(d.column) || 0, code: String(d.code ?? '').slice(0, 64), message: String(d.message ?? '').slice(0, 1024),
      severity: d.severity === 'warning' ? 'warning' as const : 'error' as const,
    })) : [];
    const references = raw.references && typeof raw.references === 'object' ? Object.fromEntries(Object.entries(raw.references).map(([k, v]) => [k, String(v)])) : {};
    return { validation, diagnostics, references, hostVersion: 'unknown', ...(validation === 'not_run' ? { reason: typeof raw.reason === 'string' ? raw.reason : 'sidecar_result_invalid' } : {}) };
  }
  private ensure(): Promise<JsonlPeer | undefined> {
    if (this.closing || this.options.disabled) return Promise.resolve(undefined);
    if (this.peer) return Promise.resolve(this.peer);
    return this.starting ??= this.start().finally(() => { this.starting = undefined; });
  }
  private async start(): Promise<JsonlPeer | undefined> {
    if (!existsSync(this.options.service) || !existsSync(this.options.references)) return undefined;
    const child = spawn(this.options.dotnet ?? 'dotnet', [this.options.service, '--references', this.options.references], {
      stdio: ['pipe', 'pipe', 'pipe'], env: {
        PATH: process.env.PATH ?? '/usr/bin', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
        // Workstation GC and a managed-heap ceiling: this process shares the service's cgroup, so its
        // growth under load has to be bounded from inside. Most of its resident set is the reference
        // metadata (measured 170 MB anonymous, 28 MB mapped), which this limit does not cover — it caps
        // what compilation itself can add on top.
        DOTNET_gcServer: '0', DOTNET_GCHeapHardLimit: '0x20000000',
        // Without this the runtime opens a diagnostics IPC socket and a debug pipe in /tmp on
        // startup. Nothing here attaches a profiler, and an audit of this process should be able
        // to say it opens no socket at all rather than one it has to explain away.
        DOTNET_EnableDiagnostics: '0',
      },
    });
    const peer = new JsonlPeer(child.stdout!, child.stdin!);
    child.stderr!.on('data', () => {});
    const retire = () => { if (this.child === child) { peer.close(); this.peer = undefined; this.child = undefined; } };
    child.once('exit', retire); child.once('error', retire);
    this.child = child; this.peer = peer;
    try {
      // First call pays the metadata load; give it room, then hold the normal deadline afterwards.
      const ready = await peer.call<{ lanes?: unknown }>('ping', {}, Math.max(this.deadlineMs, 15_000));
      this.lanes = Array.isArray(ready?.lanes) ? ready.lanes.filter((lane): lane is string => typeof lane === 'string') : ['CSharpCode'];
      return peer;
    } catch { retire(); child.kill(); return undefined; }
  }
  private retire(): void {
    const child = this.child; this.peer?.close(); this.peer = undefined; this.child = undefined; this.consecutiveTimeouts = 0;
    if (child && !child.killed) child.kill();
  }
}

export interface SidecarResolution { sidecar: CompileSidecar; status: 'ready' | 'absent' | 'unverified'; reason?: string }
interface SidecarProvenance { service?: string; referenceDirectory?: string; references?: { name: string; sha256: string }[] }

/**
 * Bind the compile check to what the release actually shipped.
 *
 * The release records the sidecar's reference set and each file's hash in `SOURCE.json`; a release whose
 * files no longer match that record cannot claim to compile candidates the way the host does, so the
 * check is disabled rather than run against an unknown reference set. Either way the service starts: an
 * unverifiable check is a missing check, not a broken service.
 */
export function resolveCompileSidecar(releaseRoot: string, overrides: Partial<CompileSidecarOptions> = {}): SidecarResolution {
  const disabled = (status: 'absent' | 'unverified', reason: string): SidecarResolution =>
    ({ sidecar: new CompileSidecar({ service: '', references: '', ...overrides, disabled: reason }), status, reason });
  let provenance: SidecarProvenance | undefined;
  try {
    const source = JSON.parse(readFileSync(join(releaseRoot, 'SOURCE.json'), 'utf8')) as { compileSidecar?: SidecarProvenance };
    provenance = source.compileSidecar;
  } catch { return disabled('absent', 'sidecar_absent'); }
  if (!provenance?.service || !provenance.referenceDirectory || !Array.isArray(provenance.references) || !provenance.references.length) {
    return disabled('absent', 'sidecar_absent');
  }
  const service = join(releaseRoot, provenance.service);
  const references = join(releaseRoot, provenance.referenceDirectory);
  if (!existsSync(service)) return disabled('unverified', 'sidecar_unverified');
  for (const reference of provenance.references) {
    const path = join(references, reference.name);
    if (!existsSync(path)) return disabled('unverified', 'sidecar_unverified');
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== reference.sha256) return disabled('unverified', 'sidecar_unverified');
  }
  return { sidecar: new CompileSidecar({ service, references, ...overrides }), status: 'ready' };
}
