import type { ArtifactRef } from './generated/types.js';

/**
 * Hybrid-modeling result card payload (aimo/hybrid-result/v1). Produced by the Cloud hybrid bridge from
 * `@aimo/hybrid-modeling` evaluation evidence and published as an immutable managed artifact; the web canvas renders it.
 * The completeness claim (`fullyParametric`) is always recomputed from the parts by consumers.
 */
export const HYBRID_RESULT_MEDIA_TYPE = 'application/vnd.aimo.hybrid-result+json';
export type HybridRepresentation = 'mesh' | 'control-structure' | 'parameter-program' | 'differentiable';
export type HybridDerivative = 'analytic' | 'autodiff' | 'finite_difference' | 'none';
export interface HybridMetric { id: string; value: number; threshold: number | null; unit: string; passed: boolean | null }
export interface HybridParameter { name: string; value: number; unit: string; min: number; max: number; affects: string[] }
export interface HybridPart {
  partId: string; label: string; required: boolean; representation: HybridRepresentation; derivative: HybridDerivative;
  residualMesh: boolean; parameters: HybridParameter[]; unmet: string[]; metrics: HybridMetric[];
}
export interface HybridResult {
  schemaVersion: 'aimo/hybrid-result/v1'; title: string; assemblyRevision: string; intentRevision: string;
  profile: { id: string; version: number; hash: string; unit: string };
  previews: { reference: ArtifactRef | null; current: ArtifactRef | null };
  parts: HybridPart[]; metrics: HybridMetric[]; unmet: string[];
  evaluationPassed: boolean; fullyParametric: boolean; status: 'complete' | 'partial' | 'failed';
  convergence: { round: number; score: number }[];
  candidates: { id: string; label: string; score: number | null; accepted: boolean }[];
  stop: { reason: string; usage: Record<string, number> } | null;
  provenance: { sources: string[]; generator: string | null; bypass: boolean };
}

const fail = (path: string): never => { throw new Error('hybrid_result_invalid: ' + path); };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, path: string, max = 512): string => typeof v === 'string' && v.length <= max ? v : fail(path);
const num = (v: unknown, path: string): number => typeof v === 'number' && Number.isFinite(v) ? v : fail(path);
const bool = (v: unknown, path: string): boolean => typeof v === 'boolean' ? v : fail(path);
const list = <T>(v: unknown, path: string, max: number, item: (x: unknown, p: string) => T): T[] => Array.isArray(v) && v.length <= max ? v.map((x, i) => item(x, `${path}/${i}`)) : fail(path);
const oneOf = <T extends string>(v: unknown, path: string, values: readonly T[]): T => values.includes(v as T) ? v as T : fail(path);
const ref = (v: unknown, path: string): ArtifactRef | null => v === null ? null : isObject(v) && typeof v.artifactId === 'string' && Number.isInteger(v.version) && (v.version as number) >= 1 ? { artifactId: v.artifactId, version: v.version as number } : fail(path);
const metric = (v: unknown, p: string): HybridMetric => {
  if (!isObject(v)) return fail(p);
  return { id: str(v.id, p + '/id'), value: num(v.value, p + '/value'), threshold: v.threshold === null ? null : num(v.threshold, p + '/threshold'), unit: str(v.unit, p + '/unit', 32), passed: v.passed === null ? null : bool(v.passed, p + '/passed') };
};

/** True only when every required part has tested controls, nothing is unmet and independent evaluation passed. */
export function hybridFullyParametric(result: Pick<HybridResult, 'parts' | 'unmet' | 'evaluationPassed'>): boolean {
  return result.evaluationPassed && result.unmet.length === 0 && result.parts.length > 0
    && result.parts.every(p => !p.required || (p.representation !== 'mesh' && p.parameters.length > 0 && p.unmet.length === 0));
}

export function validateHybridResult(value: unknown): HybridResult {
  if (!isObject(value) || value.schemaVersion !== 'aimo/hybrid-result/v1') return fail('/schemaVersion');
  const v = value;
  const profile = isObject(v.profile) ? { id: str(v.profile.id, '/profile/id'), version: num(v.profile.version, '/profile/version'), hash: str(v.profile.hash, '/profile/hash', 80), unit: str(v.profile.unit, '/profile/unit', 16) } : fail('/profile');
  const previews = isObject(v.previews) ? { reference: ref(v.previews.reference, '/previews/reference'), current: ref(v.previews.current, '/previews/current') } : fail('/previews');
  const parts = list(v.parts, '/parts', 64, (x, p) => {
    if (!isObject(x)) return fail(p);
    return { partId: str(x.partId, p + '/partId', 128), label: str(x.label, p + '/label', 128), required: bool(x.required, p + '/required'),
      representation: oneOf(x.representation, p + '/representation', ['mesh', 'control-structure', 'parameter-program', 'differentiable'] as const),
      derivative: oneOf(x.derivative, p + '/derivative', ['analytic', 'autodiff', 'finite_difference', 'none'] as const), residualMesh: bool(x.residualMesh, p + '/residualMesh'),
      parameters: list(x.parameters, p + '/parameters', 64, (y, q) => isObject(y) ? { name: str(y.name, q + '/name', 128), value: num(y.value, q + '/value'), unit: str(y.unit, q + '/unit', 32), min: num(y.min, q + '/min'), max: num(y.max, q + '/max'), affects: list(y.affects, q + '/affects', 64, (z, r) => str(z, r, 128)) } : fail(q)),
      unmet: list(x.unmet, p + '/unmet', 64, (z, r) => str(z, r)), metrics: list(x.metrics, p + '/metrics', 64, metric) };
  });
  if (parts.length === 0 || new Set(parts.map(p => p.partId)).size !== parts.length) fail('/parts');
  const result: HybridResult = {
    schemaVersion: 'aimo/hybrid-result/v1', title: str(v.title, '/title', 256), assemblyRevision: str(v.assemblyRevision, '/assemblyRevision', 128), intentRevision: str(v.intentRevision, '/intentRevision', 128),
    profile, previews, parts, metrics: list(v.metrics, '/metrics', 256, metric), unmet: list(v.unmet, '/unmet', 256, (z, r) => str(z, r)),
    evaluationPassed: bool(v.evaluationPassed, '/evaluationPassed'), fullyParametric: bool(v.fullyParametric, '/fullyParametric'),
    status: oneOf(v.status, '/status', ['complete', 'partial', 'failed'] as const),
    convergence: list(v.convergence, '/convergence', 1000, (x, p) => isObject(x) ? { round: num(x.round, p + '/round'), score: num(x.score, p + '/score') } : fail(p)),
    candidates: list(v.candidates, '/candidates', 64, (x, p) => isObject(x) ? { id: str(x.id, p + '/id', 128), label: str(x.label, p + '/label', 128), score: x.score === null ? null : num(x.score, p + '/score'), accepted: bool(x.accepted, p + '/accepted') } : fail(p)),
    stop: v.stop === null ? null : isObject(v.stop) && isObject(v.stop.usage) ? { reason: str(v.stop.reason, '/stop/reason', 64), usage: Object.fromEntries(Object.entries(v.stop.usage).map(([k, x]) => [str(k, '/stop/usage', 64), num(x, '/stop/usage/' + k)])) } : fail('/stop'),
    provenance: isObject(v.provenance) ? { sources: list(v.provenance.sources, '/provenance/sources', 64, (z, r) => str(z, r)), generator: v.provenance.generator === null ? null : str(v.provenance.generator, '/provenance/generator', 128), bypass: bool(v.provenance.bypass, '/provenance/bypass') } : fail('/provenance'),
  };
  // A producer cannot claim completeness that the parts do not support.
  if (result.fullyParametric !== hybridFullyParametric(result) || (result.status === 'complete') !== result.fullyParametric) fail('/fullyParametric');
  return result;
}
