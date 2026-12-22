// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from '../core/contracts.js';
import { createArchitecturalPatch } from '../core/architectural.js';
import { DEFAULT_THRESHOLDS, freezeProfile, type EvaluationProfile, type OpeningCheck } from '../core/evaluation.js';
import { fingerprint, sha256 } from '../core/hash.js';
import { MeshDistance, bounds, boxMesh, diagonal, encodeMesh, gridMesh, meshPoints, mergeMeshes, triangle, triangleCount, type MeshData } from '../core/mesh.js';
import { patchMesh } from '../core/mesh-fit.js';
import type { DeclaredTopology, TopologyRelation } from '../core/topology.js';
import { nonempty } from '../core/validation.js';

export const BENCHMARK_ID = 'aimo-architectural-hybrid';
export const BENCHMARK_VERSION = 1;
export const CATEGORIES = ['massing', 'curved-roof', 'perforated-twisted-envelope', 'repeated-facade', 'landscape-terrain', 'interior-structure'] as const;
export type Category = typeof CATEGORIES[number];
export type Modality = 'text' | 'photo' | 'sketch' | 'known-3d';
type Params = Record<string, number>;
export interface BuiltSample {
  parts: { id: string; declared: DeclaredTopology; mesh: MeshData }[]; relations: TopologyRelation[];
  /** Points that the local edit must not move (supports, bases, boundaries). */
  protectedAnchors: { id: string; point: Vec3 }[];
  /** A point the edited geometry must reach: the measurable local edit target. */
  editProbe: { id: string; point: Vec3 };
  openings: OpeningCheck[];
}
export interface SampleDefinition {
  id: string; category: Category; modality: Modality; prompt: string;
  scale: { assumption: 'measured' | 'normalized'; unit: 'm'; note: string };
  parameters: Record<string, { value: number; min: number; max: number; unit: string }>;
  edit: { parameter: string; to: number; description: string };
  build(p: Params): BuiltSample;
}
/** Licence and provenance of a sample's inputs; real photographs need attribution and realPhoto=true. */
export interface SampleSource { kind: string; generator: string; license: string; realPhoto: boolean; thirdPartyContent: boolean; note: string; attribution?: string; }
const SOURCE: SampleSource = Object.freeze({ kind: 'synthetic-generator', generator: `@aimo/hybrid-modeling/benchmarks@${BENCHMARK_VERSION}`, license: 'LicenseRef-AiMo-Repository',
  realPhoto: false, thirdPartyContent: false, note: 'Geometry and reference drawings are generated deterministically; no external image or model is used.' });

/** Rectilinear grid in a plane with selected cells removed (openings). `map` places (a,b) into 3D. */
function perforatedGrid(as: number[], bs: number[], hole: (i: number, j: number) => boolean, map: (a: number, b: number) => Vec3): MeshData {
  const positions: number[] = [], indices: number[] = [], cols = bs.length;
  for (const a of as) for (const b of bs) positions.push(...map(a, b));
  for (let i = 0; i < as.length - 1; i++) for (let j = 0; j < bs.length - 1; j++) {
    if (hole(i, j)) continue; const p = i * cols + j, q = p + cols; indices.push(p, q, p + 1, p + 1, q, q + 1);
  }
  return { positions, indices };
}
const range = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
function bays(count: number, bay: number, open: number): number[] {
  return range(count, i => [i * bay, i * bay + (bay - open) / 2, i * bay + (bay + open) / 2]).flat().concat(count * bay);
}

export const SAMPLES: SampleDefinition[] = [
  { id: 'massing-l-podium-tower', category: 'massing', modality: 'text', prompt: 'An L-shaped four-storey podium with a slender tower rising from its east wing.',
    scale: { assumption: 'measured', unit: 'm', note: 'Storey heights and footprint stated in the brief.' },
    parameters: { towerHeight: { value: 40, min: 20, max: 80, unit: 'm' } }, edit: { parameter: 'towerHeight', to: 52, description: 'Raise the tower; the podium stays.' },
    build: p => ({ parts: [
      { id: 'podium', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [40, 20, 14]) },
      { id: 'tower', declared: 'closed-solid', mesh: boxMesh([28, 4, 14], [38, 16, 14 + p.towerHeight]) },
    ], relations: [{ a: 'podium', b: 'tower', kind: 'intended-union' }],
    protectedAnchors: [{ id: 'podium-roof-west', point: [0, 0, 14] }, { id: 'podium-roof-sw', point: [0, 20, 14] }], editProbe: { id: 'tower-top', point: [33, 10, 14 + p.towerHeight] }, openings: [] }) },
  { id: 'massing-stacked-offset', category: 'massing', modality: 'photo', prompt: 'Three stacked, alternately offset boxes as seen in a street photograph.',
    scale: { assumption: 'normalized', unit: 'm', note: 'No dimension in the image; errors reported relative to the reference diagonal.' },
    parameters: { offset: { value: 4, min: 0, max: 8, unit: 'm' } }, edit: { parameter: 'offset', to: 6, description: 'Increase the cantilever of the middle box only.' },
    build: p => ({ parts: [
      { id: 'base', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [20, 12, 6]) },
      { id: 'middle', declared: 'closed-solid', mesh: boxMesh([p.offset, 0, 6], [20 + p.offset, 12, 12]) },
      { id: 'top', declared: 'closed-solid', mesh: boxMesh([0, 0, 12], [20, 12, 18]) },
    ], relations: [{ a: 'base', b: 'middle', kind: 'intended-union' }, { a: 'middle', b: 'top', kind: 'intended-union' }],
    protectedAnchors: [{ id: 'base-corner', point: [0, 0, 0] }, { id: 'top-corner', point: [0, 0, 18] }], editProbe: { id: 'middle-cantilever', point: [20 + p.offset, 6, 9] }, openings: [] }) },
  { id: 'roof-saddle-entrance', category: 'curved-roof', modality: 'sketch', prompt: 'A hand-drawn saddle roof on four point supports with a raised entrance bay.',
    scale: { assumption: 'measured', unit: 'm', note: 'Span and depth annotated on the sketch; rise read from the elevation.' },
    parameters: { rise: { value: 3, min: 0.5, max: 8, unit: 'm' } }, edit: { parameter: 'rise', to: 4.2, description: 'Raise the roof crown; the four supports stay.' },
    build: p => {
      const patch = createArchitecturalPatch({ kind: 'roof', span: 24, depth: 18, rise: p.rise }, { topologyRevision: 'roof-t1', objectiveRevision: 'sample', correspondenceRevision: 'uv' });
      return { parts: [{ id: 'roof', declared: 'open-shell', mesh: patchMesh(patch, 12) }], relations: [],
        protectedAnchors: [[0, 0], [24, 0], [0, 18], [24, 18]].map(([x, y], i) => ({ id: 'support-' + i, point: [x, y, 0] as Vec3 })),
        editProbe: { id: 'crown', point: [12, 9, p.rise] }, openings: [] };
    } },
  { id: 'roof-barrel-vault', category: 'curved-roof', modality: 'known-3d', prompt: 'A barrel-vaulted market hall roof from a supplied survey mesh.',
    scale: { assumption: 'measured', unit: 'm', note: 'Survey mesh supplied in metres.' },
    parameters: { rise: { value: 5, min: 2, max: 9, unit: 'm' } }, edit: { parameter: 'rise', to: 6.5, description: 'Raise the vault crown keeping springing lines.' },
    build: p => ({ parts: [{ id: 'vault', declared: 'open-shell', mesh: gridMesh(12, 16, (u, v) => [u * 30, v * 16, p.rise * (1 - (2 * v - 1) ** 2)]) }], relations: [],
      protectedAnchors: [{ id: 'spring-a', point: [0, 0, 0] }, { id: 'spring-b', point: [30, 16, 0] }], editProbe: { id: 'crown', point: [15, 8, p.rise] }, openings: [] }) },
  { id: 'envelope-twisted-perforated', category: 'perforated-twisted-envelope', modality: 'known-3d', prompt: 'A perforated ribbon envelope that twists along its length.',
    scale: { assumption: 'measured', unit: 'm', note: 'Reference ribbon supplied in metres.' },
    parameters: { twist: { value: 0.6, min: 0, max: 1.2, unit: 'rad' } }, edit: { parameter: 'twist', to: 0.9, description: 'Increase the end twist; the fixed end stays.' },
    build: p => {
      const map = (a: number, b: number): Vec3 => { const t = a / 36, ang = p.twist * t; return [a, b * Math.cos(ang), b * Math.sin(ang)]; };
      const as = range(13, i => i * 3), bs = range(7, j => -4.5 + j * 1.5);
      return { parts: [{ id: 'ribbon', declared: 'open-shell', mesh: perforatedGrid(as, bs, (i, j) => i % 3 === 1 && j % 2 === 1, map) }], relations: [],
        protectedAnchors: [{ id: 'fixed-end-a', point: [0, -4.5, 0] }, { id: 'fixed-end-b', point: [0, 4.5, 0] }], editProbe: { id: 'twisted-end', point: map(36, 4.5) }, openings: [] };
    } },
  { id: 'envelope-crossing-ribbons', category: 'perforated-twisted-envelope', modality: 'photo', prompt: 'Two sculptural ribbons that intentionally pass through each other.',
    scale: { assumption: 'normalized', unit: 'm', note: 'Photograph without scale reference.' },
    parameters: { width: { value: 3, min: 1.5, max: 5, unit: 'm' } }, edit: { parameter: 'width', to: 4, description: 'Widen both ribbons; the crossing remains intentional.' },
    build: p => ({ parts: [
      { id: 'ribbon-a', declared: 'open-shell', mesh: gridMesh(10, 2, (u, v) => [u * 20, (v - 0.5) * p.width, u * 10]) },
      { id: 'ribbon-b', declared: 'open-shell', mesh: gridMesh(2, 10, (u, v) => [10 + (u - 0.5) * p.width, (v - 0.5) * 20, 3 + v * 4]) },
    ], relations: [{ a: 'ribbon-a', b: 'ribbon-b', kind: 'intentional-interpenetration' }],
    protectedAnchors: [{ id: 'a-start', point: [0, 0, 0] }, { id: 'b-start', point: [10, -10, 3] }], editProbe: { id: 'a-edge', point: [20, p.width / 2, 10] }, openings: [] }) },
  { id: 'facade-punched-windows', category: 'repeated-facade', modality: 'text', prompt: 'A four-bay, three-storey facade with punched windows of equal width.',
    scale: { assumption: 'measured', unit: 'm', note: 'Bay width and storey height stated in the brief.' },
    parameters: { windowWidth: { value: 2.4, min: 1, max: 4, unit: 'm' } }, edit: { parameter: 'windowWidth', to: 3, description: 'Widen every window; storey lines and wall edges stay.' },
    build: p => {
      const xs = bays(4, 5, p.windowWidth), zs = range(3, i => [i * 4, i * 4 + 1, i * 4 + 3]).flat().concat(12);
      const mesh = perforatedGrid(xs, zs, (i, j) => i % 3 === 1 && j % 3 === 1, (x, z) => [x, 0, z]);
      return { parts: [{ id: 'facade', declared: 'open-shell', mesh }], relations: [],
        protectedAnchors: [{ id: 'corner-bottom', point: [0, 0, 0] }, { id: 'corner-top', point: [20, 0, 12] }],
        editProbe: { id: 'window-jamb', point: [2.5 + p.windowWidth / 2, 0, 0.5] },
        openings: range(4, b => ({ id: 'window-' + b, axis: 'y' as const, rect: [b * 5 + 2.5 - p.windowWidth / 2 + 0.2, 1.2, b * 5 + 2.5 + p.windowWidth / 2 - 0.2, 2.8] as [number, number, number, number] })) };
    } },
  { id: 'facade-repeated-fins', category: 'repeated-facade', modality: 'sketch', prompt: 'A sketched wall with evenly spaced vertical fins.',
    scale: { assumption: 'normalized', unit: 'm', note: 'Sketch proportions only.' },
    parameters: { spacing: { value: 3, min: 2, max: 5, unit: 'm' } }, edit: { parameter: 'spacing', to: 3.6, description: 'Increase fin spacing; the wall and the first fin stay.' },
    build: p => ({ parts: [
      { id: 'wall', declared: 'open-shell', mesh: gridMesh(8, 2, (u, v) => [u * 24, 0, v * 8]) },
      ...range(5, i => ({ id: 'fin-' + i, declared: 'closed-solid' as const, mesh: boxMesh([1 + i * p.spacing, -1, 0], [1.3 + i * p.spacing, 0, 8]) })),
    ], relations: range(5, i => ({ a: 'wall', b: 'fin-' + i, kind: 'intended-union' as const })),
    protectedAnchors: [{ id: 'wall-corner', point: [0, 0, 0] }, { id: 'first-fin', point: [1, -1, 0] }], editProbe: { id: 'last-fin', point: [1 + 4 * p.spacing, -1, 4] }, openings: [] }) },
  { id: 'landscape-hill', category: 'landscape-terrain', modality: 'photo', prompt: 'A landscaped mound photographed from a nearby path.',
    scale: { assumption: 'normalized', unit: 'm', note: 'Photograph; the path width is the only rough cue.' },
    parameters: { peak: { value: 6, min: 2, max: 12, unit: 'm' } }, edit: { parameter: 'peak', to: 8, description: 'Raise the summit; the site boundary stays.' },
    build: p => ({ parts: [{ id: 'terrain', declared: 'open-shell', mesh: gridMesh(16, 16, (u, v) => [u * 60, v * 60, p.peak * Math.exp(-(((u - 0.5) ** 2 + (v - 0.5) ** 2) / 0.04))]) }], relations: [],
      protectedAnchors: [{ id: 'boundary-0', point: [0, 0, p.peak * Math.exp(-12.5)] }, { id: 'boundary-1', point: [60, 60, p.peak * Math.exp(-12.5)] }], editProbe: { id: 'summit', point: [30, 30, p.peak] }, openings: [] }) },
  { id: 'landscape-terraces', category: 'landscape-terrain', modality: 'text', prompt: 'Five garden terraces stepping down a slope.',
    scale: { assumption: 'measured', unit: 'm', note: 'Terrace depth and riser height from the brief.' },
    parameters: { riser: { value: 0.9, min: 0.3, max: 1.8, unit: 'm' } }, edit: { parameter: 'riser', to: 1.2, description: 'Increase every riser; the lowest terrace footprint stays.' },
    build: p => ({ parts: range(5, i => ({ id: 'terrace-' + i, declared: 'closed-solid' as const, mesh: boxMesh([0, i * 4, 0], [20, (i + 1) * 4, (i + 1) * p.riser]) })),
      relations: range(4, i => ({ a: 'terrace-' + i, b: 'terrace-' + (i + 1), kind: 'intended-union' as const })),
      protectedAnchors: [{ id: 'footprint-0', point: [0, 0, 0] }, { id: 'footprint-1', point: [20, 4, 0] }], editProbe: { id: 'top-terrace', point: [10, 18, 5 * p.riser] }, openings: [] }) },
  { id: 'interior-room-doorway', category: 'interior-structure', modality: 'sketch', prompt: 'A sketched room interior with a single doorway in the front wall.',
    scale: { assumption: 'measured', unit: 'm', note: 'Door height 2.1 m used as the scale reference.' },
    parameters: { doorWidth: { value: 1.2, min: 0.8, max: 2.4, unit: 'm' } }, edit: { parameter: 'doorWidth', to: 1.8, description: 'Widen the doorway; the room corners stay.' },
    build: p => {
      const xs = [0, 3 - p.doorWidth / 2, 3 + p.doorWidth / 2, 6], zs = [0, 2.1, 3];
      return { parts: [
        { id: 'front-wall', declared: 'open-shell', mesh: perforatedGrid(xs, zs, (i, j) => i === 1 && j === 0, (x, z) => [x, 0, z]) },
        { id: 'back-wall', declared: 'open-shell', mesh: gridMesh(3, 2, (u, v) => [u * 6, 5, v * 3]) },
        { id: 'floor', declared: 'open-shell', mesh: gridMesh(3, 3, (u, v) => [u * 6, v * 5, 0]) },
      ], relations: [{ a: 'front-wall', b: 'floor', kind: 'intended-union' }, { a: 'back-wall', b: 'floor', kind: 'intended-union' }],
      protectedAnchors: [{ id: 'room-corner-a', point: [0, 0, 3] }, { id: 'room-corner-b', point: [6, 5, 3] }], editProbe: { id: 'door-jamb', point: [3 + p.doorWidth / 2, 0, 2.1] },
      openings: [{ id: 'doorway', axis: 'y', rect: [3 - p.doorWidth / 2 + 0.1, 0.1, 3 + p.doorWidth / 2 - 0.1, 2.0], slab: [-0.1, 0.1] }] };
    } },
  { id: 'structure-pavilion-canopy', category: 'interior-structure', modality: 'known-3d', prompt: 'A pavilion canopy resting on four columns, from a supplied model.',
    scale: { assumption: 'measured', unit: 'm', note: 'Model supplied in metres.' },
    parameters: { height: { value: 4, min: 3, max: 7, unit: 'm' } }, edit: { parameter: 'height', to: 5, description: 'Raise the canopy; column bases stay.' },
    build: p => ({ parts: [
      ...[[0, 0], [10, 0], [0, 8], [10, 8]].map(([x, y], i) => ({ id: 'column-' + i, declared: 'closed-solid' as const, mesh: boxMesh([x - 0.2, y - 0.2, 0], [x + 0.2, y + 0.2, p.height]) })),
      { id: 'canopy', declared: 'open-shell', mesh: gridMesh(5, 4, (u, v) => [-1 + u * 12, -1 + v * 10, p.height]) },
    ], relations: range(4, i => ({ a: 'canopy', b: 'column-' + i, kind: 'intended-union' as const })),
    protectedAnchors: [[0, 0], [10, 0], [0, 8], [10, 8]].map(([x, y], i) => ({ id: 'base-' + i, point: [x - 0.2, y - 0.2, 0] as Vec3 })), editProbe: { id: 'canopy-centre', point: [5, 4, p.height] }, openings: [] }) },
];

export function defaults(sample: SampleDefinition): Params { return Object.fromEntries(Object.entries(sample.parameters).map(([k, v]) => [k, v.value])); }
export function combined(built: BuiltSample): MeshData { return mergeMeshes(built.parts.map(p => p.mesh)); }
export function sampleProfile(sample: SampleDefinition, built = sample.build(defaults(sample))): EvaluationProfile {
  return freezeProfile({ id: `${BENCHMARK_ID}/${sample.id}`, version: 1, unit: 'm', referenceRevision: `${sample.id}@${BENCHMARK_VERSION}`, intentRevision: `${sample.id}/edit-1`,
    topology: built.parts.length > 1 ? 'independent-parts' : built.parts[0].declared, scale: sample.scale.assumption, thresholds: { ...DEFAULT_THRESHOLDS },
    sampling: { count: 256, seed: 7 }, silhouette: { axis: 'y', resolution: 64 }, openings: built.openings, dimensions: [], anchors: built.protectedAnchors, sections: [] });
}
/** Deterministic line drawing (sketch) or flat-shaded render (photo stand-in) of the reference geometry. */
export function renderReference(mesh: MeshData, style: 'sketch' | 'photo'): string {
  const project = (p: Vec3): [number, number] => [p[0] - p[1] * 0.5, -(p[2] + p[1] * 0.35)];
  const pts = meshPoints(mesh).map(project), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys), w = Math.max(...xs) - minX || 1, h = Math.max(...ys) - minY || 1, s = 480 / Math.max(w, h);
  const f = (p: Vec3) => { const [x, y] = project(p); return `${((x - minX) * s + 16).toFixed(1)},${((y - minY) * s + 16).toFixed(1)}`; };
  const shapes: string[] = [];
  for (let t = 0; t < triangleCount(mesh); t++) {
    const [a, b, c] = triangle(mesh, t);
    if (style === 'sketch') shapes.push(`<polyline points="${f(a)} ${f(b)} ${f(c)} ${f(a)}" fill="none" stroke="#222" stroke-width="0.6"/>`);
    else { const shade = Math.round(120 + 100 * Math.abs(((b[2] - a[2]) + (c[2] - a[2])) / (Math.abs(b[2] - a[2]) + Math.abs(c[2] - a[2]) + 1))); shapes.push(`<polygon points="${f(a)} ${f(b)} ${f(c)}" fill="rgb(${shade},${shade},${shade - 20})"/>`); }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${shapes.join('')}</svg>`;
}

export interface ManifestEntry {
  id: string; version: number; category: Category; modality: Modality; prompt: string;
  scale: SampleDefinition['scale']; source: SampleSource; parameters: SampleDefinition['parameters']; edit: SampleDefinition['edit'];
  expectedTopology: Record<string, DeclaredTopology>; relations: TopologyRelation[];
  protectedAnchors: string[]; editProbe: string; openings: string[];
  geometry: { hash: string; triangles: number; diagonal: number }; reference: { kind: 'text' | 'synthetic-sketch' | 'synthetic-photo' | 'known-3d'; hash: string };
  profile: { id: string; version: number; hash: string };
  tolerances: { editTarget: number; protectedP95: number; surfaceP95: number };
}
export interface BenchmarkManifest { benchmark: string; version: number; generatedBy: string; samples: ManifestEntry[]; hash: string; }

export function manifestEntry(sample: SampleDefinition): ManifestEntry {
  const built = sample.build(defaults(sample)), mesh = combined(built), profile = sampleProfile(sample, built), diag = diagonal(bounds(meshPoints(mesh)));
  const reference = sample.modality === 'text' ? { kind: 'text' as const, hash: sha256(sample.prompt) }
    : sample.modality === 'known-3d' ? { kind: 'known-3d' as const, hash: sha256(encodeMesh(mesh)) }
    : { kind: sample.modality === 'sketch' ? 'synthetic-sketch' as const : 'synthetic-photo' as const, hash: sha256(renderReference(mesh, sample.modality === 'sketch' ? 'sketch' : 'photo')) };
  return { id: sample.id, version: BENCHMARK_VERSION, category: sample.category, modality: sample.modality, prompt: sample.prompt, scale: sample.scale, source: SOURCE,
    parameters: sample.parameters, edit: sample.edit, expectedTopology: Object.fromEntries(built.parts.map(p => [p.id, p.declared])), relations: built.relations,
    protectedAnchors: built.protectedAnchors.map(a => a.id), editProbe: built.editProbe.id, openings: built.openings.map(o => o.id),
    geometry: { hash: sha256(encodeMesh(mesh)), triangles: triangleCount(mesh), diagonal: Number(diag.toFixed(9)) }, reference,
    profile: { id: profile.id, version: profile.version, hash: profile.hash },
    tolerances: { editTarget: profile.thresholds.editTolerance, protectedP95: profile.thresholds.protectedP95Ratio, surfaceP95: profile.thresholds.surfaceP95Ratio } };
}
export function buildManifest(): BenchmarkManifest {
  const samples = SAMPLES.map(manifestEntry), body = { benchmark: BENCHMARK_ID, version: BENCHMARK_VERSION, generatedBy: SOURCE.generator, samples };
  return { ...body, hash: fingerprint(body) };
}
/** Completeness rules of task 5.4: six categories x2, text/photo/sketch coverage, licence, scale, topology, evaluation source. */
export function validateManifest(manifest: BenchmarkManifest): string[] {
  const errors: string[] = [], { hash, ...body } = manifest;
  if (fingerprint(body) !== hash) errors.push('manifest_hash_mismatch');
  if (manifest.samples.length !== 12 || new Set(manifest.samples.map(s => s.id)).size !== 12) errors.push('sample_count');
  for (const c of CATEGORIES) if (manifest.samples.filter(s => s.category === c).length !== 2) errors.push('category_coverage:' + c);
  for (const m of ['text', 'photo', 'sketch'] as const) if (!manifest.samples.some(s => s.modality === m)) errors.push('modality_coverage:' + m);
  if (!manifest.samples.some(s => Object.values(s.expectedTopology).includes('open-shell'))) errors.push('thin_shell_coverage');
  if (!manifest.samples.some(s => s.relations.some(r => r.kind === 'intentional-interpenetration'))) errors.push('interpenetration_coverage');
  for (const s of manifest.samples) {
    if (!nonempty(s.source?.license) || s.source.thirdPartyContent && !nonempty(s.source.attribution)) errors.push('license:' + s.id);
    if (s.modality === 'photo' && s.source.realPhoto !== true && s.reference.kind !== 'synthetic-photo') errors.push('photo_provenance:' + s.id);
    if (!['measured', 'normalized'].includes(s.scale?.assumption) || !nonempty(s.scale.note)) errors.push('scale:' + s.id);
    if (Object.keys(s.expectedTopology).length === 0) errors.push('topology:' + s.id);
    if (!s.edit || !(s.edit.parameter in s.parameters) || !nonempty(s.editProbe) || s.protectedAnchors.length === 0) errors.push('edit:' + s.id);
    const d = s.parameters[s.edit?.parameter]; if (d && !(s.edit.to >= d.min && s.edit.to <= d.max && s.edit.to !== d.value)) errors.push('edit_domain:' + s.id);
    if (!/^sha256:[0-9a-f]{64}$/.test(s.profile?.hash ?? '') || !/^sha256:[0-9a-f]{64}$/.test(s.geometry?.hash ?? '') || !/^sha256:[0-9a-f]{64}$/.test(s.reference?.hash ?? '')) errors.push('evaluation_source:' + s.id);
  }
  return errors;
}
/** Applies a sample's declared edit and measures it: the probe is reached and protected anchors stay on the geometry. */
export function checkSampleEdit(sample: SampleDefinition): { probeGap: number; protectedGap: number; tolerance: number; protectedTolerance: number } {
  const before = sample.build(defaults(sample)), after = sample.build({ ...defaults(sample), [sample.edit.parameter]: sample.edit.to });
  const mesh = combined(after), diag = diagonal(bounds(meshPoints(combined(before)))), d = new MeshDistance(mesh);
  requireThat(before.protectedAnchors.length > 0, 'no_protected_anchor');
  return { probeGap: d.distance(after.editProbe.point), protectedGap: Math.max(...before.protectedAnchors.map(a => d.distance(a.point))),
    tolerance: DEFAULT_THRESHOLDS.editTolerance * diag, protectedTolerance: DEFAULT_THRESHOLDS.protectedP95Ratio * diag };
}
