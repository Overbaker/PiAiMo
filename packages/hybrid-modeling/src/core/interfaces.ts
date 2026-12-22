// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { fingerprint } from './hash.js';
import { MeshDistance, type MeshData } from './mesh.js';
import { meshesIntersect } from './topology.js';
import type { ShapeAssembly, ShapeCandidate } from './assembly.js';
import { nonempty, snapshot } from './validation.js';

/** A shared boundary frozen before independent fitting: seam anchors and the allowed gap. */
export interface SharedInterface {
  id: string; revision: string; parts: [string, string]; anchors: { id: string; point: Vec3 }[];
  tolerance: number; relation: 'seam' | 'intentional-interpenetration';
}
export type InterfaceDiagnostic =
  | { code: 'seam_gap'; interface: string; revision: string; parts: [string, string]; anchor: string; gap: number; tolerance: number }
  | { code: 'collision'; interface: string | null; revision: string | null; parts: [string, string] }
  | { code: 'missing_part_geometry'; part: string };
export interface CombinedEvidence { assemblyRevision: string; interfaceRevision: string; passed: boolean; diagnostics: InterfaceDiagnostic[]; hash: string; }

export function validateInterfaces(interfaces: SharedInterface[]): void {
  requireThat(new Set(interfaces.map(i => i.id)).size === interfaces.length, 'duplicate_interface');
  for (const i of interfaces) {
    requireThat(nonempty(i.id) && nonempty(i.revision) && i.parts.length === 2 && i.parts.every(nonempty) && i.parts[0] !== i.parts[1], 'invalid_interface');
    requireThat(Number.isFinite(i.tolerance) && i.tolerance >= 0 && ['seam', 'intentional-interpenetration'].includes(i.relation), 'invalid_interface');
    requireThat(i.anchors.length > 0 && i.anchors.every(a => nonempty(a.id) && a.point.length === 3 && a.point.every(Number.isFinite)), 'invalid_interface_anchor');
  }
}
/**
 * Verifies the combined geometry of adjacent parts, which local success does not imply: each seam anchor must lie on
 * both parts within tolerance, and parts may only intersect where an interface declares it intentional.
 */
export function verifyCombinedInterfaces(assemblyRevision: string, interfaceRevision: string, interfaces: SharedInterface[], geometry: Record<string, MeshData>): CombinedEvidence {
  validateInterfaces(interfaces); const diagnostics: InterfaceDiagnostic[] = [];
  const parts = [...new Set(interfaces.flatMap(i => i.parts))];
  for (const part of parts) if (!geometry[part]) diagnostics.push({ code: 'missing_part_geometry', part });
  const distances = new Map(Object.entries(geometry).map(([id, mesh]) => [id, new MeshDistance(mesh)]));
  for (const i of interfaces) {
    const [a, b] = i.parts; const da = distances.get(a), db = distances.get(b); if (!da || !db) continue;
    for (const anchor of i.anchors) {
      const gap = da.distance(anchor.point) + db.distance(anchor.point);
      if (gap > i.tolerance) diagnostics.push({ code: 'seam_gap', interface: i.id, revision: i.revision, parts: [a, b], anchor: anchor.id, gap, tolerance: i.tolerance });
    }
  }
  const ids = Object.keys(geometry).sort();
  for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) {
    const declared = interfaces.find(i => i.relation === 'intentional-interpenetration' && i.parts.includes(ids[x]) && i.parts.includes(ids[y]));
    if (!declared && meshesIntersect(geometry[ids[x]], geometry[ids[y]])) {
      const seam = interfaces.find(i => i.parts.includes(ids[x]) && i.parts.includes(ids[y]));
      diagnostics.push({ code: 'collision', interface: seam?.id ?? null, revision: seam?.revision ?? null, parts: [ids[x], ids[y]] });
    }
  }
  const body = { assemblyRevision, interfaceRevision, passed: diagnostics.length === 0, diagnostics };
  return snapshot({ ...body, hash: fingerprint(body) });
}
/**
 * Rebasing never mutates a candidate: it produces a new candidate identity against the current baseline, which must
 * then pass dependency and combined interface checks again before acceptance.
 */
export function rebaseCandidate(candidate: ShapeCandidate, current: ShapeAssembly, readSet: Record<string, string>): ShapeCandidate {
  requireThat(candidate.baselineRevision !== current.revision || candidate.interfaceRevision !== current.interfaceRevision || candidate.intentRevision !== current.intentRevision, 'rebase_not_required');
  for (const id of candidate.replaces) requireThat(readSet[id] === current.parts.find(p => p.id === id)?.revision, 'rebase_read_set_incomplete', id);
  return snapshot({ ...candidate, id: `${candidate.id}~rebased@${current.revision}`, baselineRevision: current.revision, intentRevision: current.intentRevision, interfaceRevision: current.interfaceRevision, readSet });
}
