// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Capability = 'shape.generate' | 'shape.decompose' | 'shape.parameterize' |
  'shape.fit.geometry' | 'shape.fit.program' | 'shape.evaluate' | 'shape.realize';
export type Derivative = 'analytic' | 'autodiff' | 'finite_difference' | 'none';
export type Unit = 'm' | 'mm' | 'cm';
export type Topology = 'open-shell' | 'closed-solid' | 'independent-parts';
export type Vec3 = [number, number, number];
/** Coordinates map to world metres using origin + rotation * (point * scale). */
export interface CoordinateFrame { unit: Unit; origin: Vec3; rotation: [Vec3, Vec3, Vec3]; scale: number; }
export interface AssetRef {
  id: string; version: string; hash: string; mediaType: string; bytes: number;
  representation: string; frame: CoordinateFrame; sourceRefs: string[];
}
export interface ModuleManifest {
  id: string; version: string; protocol: 'hybrid-module/v1'; implementation: string;
  capability: Capability; inputSchema: string; outputSchema: string;
  representations: string[]; units: Unit[]; topologies: Topology[];
  derivatives: Derivative[]; resources: { kind: 'cpu' | 'gpu' | 'remote'; maxConcurrent: number };
}
export interface ModuleProfile { moduleId: string; version: string; config: Json; }
export interface ModelingInput {
  schema: string; assets: AssetRef[]; representation: string; unit: Unit; topology: Topology;
  derivative: Derivative; baselineRevision: string; intentRevision: string;
  partIds: string[]; interfaceRevision: string; evaluationProfile: string; payload: Json;
}
export interface ModuleOutput {
  schema: string; assets: AssetRef[]; payload: Json; diagnostics: string[];
  observedModel?: { provider: string; id: string };
}
export interface AssetPort {
  read(ref: AssetRef, signal: AbortSignal): Promise<Uint8Array>;
  write(data: Uint8Array, metadata: Omit<AssetRef, 'id' | 'version' | 'hash' | 'bytes'>, signal: AbortSignal): Promise<AssetRef>;
}
export interface ModelPort {
  complete(request: { provider: string; id: string; instruction: string; input: Json }, signal: AbortSignal):
    Promise<{ output: Json; observedModel: { provider: string; id: string } }>;
}
/** Compute implementation controls isolated execution and resource admission. */
export interface ComputePort { execute(operation: string, input: Json, signal: AbortSignal): Promise<Json>; }
export interface ModuleContext {
  signal: AbortSignal; assets: AssetPort; model?: ModelPort; compute?: ComputePort;
  checkpoint(receipt: Json): Promise<void>;
}
export interface ModelingModule {
  manifest: ModuleManifest;
  validateInput(payload: Json): void;
  validateConfig(config: Json): void;
  validateOutput(output: ModuleOutput): void;
  execute(input: ModelingInput, config: Json, context: ModuleContext): Promise<ModuleOutput>;
  /**
   * Optional delivery recovery from a recorded receipt. Implementations may only query or download the original
   * external job; they must never submit new paid work, call a language model or touch a host document.
   */
  recover?(input: ModelingInput, config: Json, receipt: Json, context: ModuleContext): Promise<ModuleOutput>;
}
export interface JobRecord {
  id: string; scope: string; submissionKey: string; requestHash: string;
  profile: ModuleProfile; manifest: ModuleManifest; input: ModelingInput;
  state: JobState;
  receipt?: Json; output?: ModuleOutput; error?: string;
  /** External identity once known from a receipt; recovery queries it and never resubmits. */
  provider?: { name: string; jobId: string };
  /** Reconciliation attempts after an unknown, interrupted or failed delivery. */
  attempts?: number;
  /** A result that arrived after cancellation: kept for resource accounting, never published. */
  lateResult?: { assets: string[]; diagnostics: string[] };
}
export type JobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted' | 'unknown';
/** Atomic and scoped; implementations must serialize these operations. */
export interface JobPort {
  admit(record: JobRecord): JobRecord;
  find(scope: string, submissionKey: string): JobRecord | undefined;
  get(scope: string, id: string): JobRecord | undefined;
  update(scope: string, id: string, expected: JobRecord['state'], patch: Partial<JobRecord>): boolean;
  list(scope: string): JobRecord[];
}
export class HybridError extends Error {
  constructor(readonly code: string, detail?: string) { super(detail ? `${code}: ${detail}` : code); this.name = 'HybridError'; }
}
/**
 * A known, final failure: the implementation refused the work before any paid submission, or the external provider
 * reported the job as ended without a result. Jobs record it as `failed` (not `unknown`); nothing paid is pending.
 */
export class DefiniteFailure extends HybridError {
  constructor(code: string, detail?: string) { super(code, detail); this.name = 'DefiniteFailure'; }
}
export function requireThat(ok: unknown, code: string, detail?: string): asserts ok {
  if (!ok) throw new HybridError(code, detail);
}
