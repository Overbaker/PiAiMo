// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type AssetRef } from './contracts.js';
import { snapshot, validateAsset } from './validation.js';
export interface ShapePart {
  id: string; revision: string; source: AssetRef; active: AssetRef; topologyRevision: string;
  parameters: Record<string, { value: number; min: number; max: number; unit: string }>;
  editable: string[]; lineage: string[];
}
export interface ShapeAssembly { revision: string; intentRevision: string; interfaceRevision: string; parts: ShapePart[]; }
export interface ShapeCandidate {
  id: string; baselineRevision: string; intentRevision: string; interfaceRevision: string;
  readSet: Record<string, string>; replaces: string[]; parts: ShapePart[];
}
export interface AssemblyEvaluation { assemblyRevision: string; profile: string; passed: boolean; diagnostics: string[]; }
export interface AssemblyPort { get(): ShapeAssembly; compareAndSwap(expectedRevision: string, value: ShapeAssembly): boolean; }
export function validateAssembly(assembly: ShapeAssembly): void {
  requireThat([assembly.revision,assembly.intentRevision,assembly.interfaceRevision].every(x => typeof x === 'string' && x.length > 0), 'assembly_revision_missing');
  requireThat(Array.isArray(assembly.parts) && assembly.parts.length > 0 && new Set(assembly.parts.map(p=>p.id)).size === assembly.parts.length, 'duplicate_parts');
  for (const p of assembly.parts) {
    requireThat(p.id && p.revision && p.topologyRevision && Array.isArray(p.editable) && Array.isArray(p.lineage), 'invalid_part');
    validateAsset(p.source); validateAsset(p.active);
    for (const [name, parameter] of Object.entries(p.parameters)) {
      requireThat(name && parameter.unit && [parameter.min,parameter.max,parameter.value].every(Number.isFinite) && parameter.min <= parameter.value && parameter.value <= parameter.max, 'parameter_out_of_domain');
    }
  }
}
/** Builds an isolated combined candidate. Caller must independently evaluate and CAS-publish it. */
export function combineShapeCandidates(base: ShapeAssembly, candidates: ShapeCandidate[], revision: string): ShapeAssembly {
  validateAssembly(base); requireThat(candidates.length > 0 && revision && revision !== base.revision, 'invalid_candidate_batch');
  const replacing = new Set<string>(), added = new Set<string>();
  for (const c of candidates) {
    requireThat(c.baselineRevision === base.revision && c.intentRevision === base.intentRevision && c.interfaceRevision === base.interfaceRevision, 'stale_candidate');
    requireThat(c.replaces.length > 0 && new Set(c.replaces).size === c.replaces.length && c.parts.length > 0, 'invalid_replacement');
    for (const [id, rev] of Object.entries(c.readSet)) requireThat(base.parts.find(p => p.id === id)?.revision === rev, 'stale_dependency');
    for (const id of c.replaces) {
      const old = base.parts.find(p=>p.id === id); requireThat(old && c.readSet[id] === old.revision, 'missing_replacement_dependency');
      requireThat(!replacing.has(id), 'conflicting_candidates'); replacing.add(id);
    }
    for (const p of c.parts) {
      requireThat(!added.has(p.id), 'duplicate_parts'); added.add(p.id);
      const old = base.parts.find(x=>x.id===p.id);
      requireThat(!old || c.replaces.includes(p.id), 'part_identity_collision');
      requireThat(!old || p.revision !== old.revision, 'part_revision_unchanged');
      requireThat(c.replaces.some(id=>p.lineage.includes(id)), 'missing_part_lineage');
    }
  }
  const combined = snapshot({ ...base, revision, parts: [...base.parts.filter(p=>!replacing.has(p.id)), ...candidates.flatMap(c=>c.parts)] });
  validateAssembly(combined); return combined;
}
export async function acceptShapeCandidates(store: AssemblyPort, candidates: ShapeCandidate[], revision: string, profile: string,
  evaluate: (combined: ShapeAssembly) => Promise<AssemblyEvaluation>): Promise<ShapeAssembly> {
  const base = snapshot(store.get()), combined = combineShapeCandidates(base, candidates, revision);
  const evidence = await evaluate(combined);
  requireThat(evidence.assemblyRevision === revision && evidence.profile === profile && evidence.passed, 'assembly_verification_failed');
  requireThat(store.compareAndSwap(base.revision, combined), 'stale_candidate');
  return combined;
}
