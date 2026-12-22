// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type AssetPort, type AssetRef, type CoordinateFrame, type Json, type ModelingModule, type ModuleManifest } from '../core/contracts.js';
import { MESH_MEDIA_TYPE, connectedComponents, decodeMesh, encodeMesh, triangleCount, type MeshData } from '../core/mesh.js';
import { nonempty, object, validateAsset } from '../core/validation.js';
import { validateFrame } from '../core/coordinates.js';

export const assetKey = (a: AssetRef) => `${a.id}@${a.version}#${a.hash}`;
export interface ExistingMeshProvenance {
  kind: 'existing-mesh'; source: string; authorizedBy: string;
  /** An imported mesh bypasses generation; it is never evidence of a (second) generation implementation. */
  generator: null; countsAsGenerationImplementation: false;
}
/**
 * Generation bypass: an authorized existing mesh becomes an immutable neutral asset that decomposition and fitting
 * consume directly. No provider, credential or network is involved.
 */
export async function importExistingMesh(assets: AssetPort, mesh: MeshData, meta: { frame: CoordinateFrame; source: string; authorizedBy: string }, signal: AbortSignal):
  Promise<{ asset: AssetRef; provenance: ExistingMeshProvenance }> {
  requireThat(nonempty(meta.source) && nonempty(meta.authorizedBy), 'existing_mesh_authorization_required'); validateFrame(meta.frame);
  const asset = await assets.write(encodeMesh(mesh), { mediaType: MESH_MEDIA_TYPE, representation: 'mesh', frame: meta.frame, sourceRefs: ['existing:' + meta.source] }, signal);
  validateAsset(asset);
  return { asset, provenance: { kind: 'existing-mesh', source: meta.source, authorizedBy: meta.authorizedBy, generator: null, countsAsGenerationImplementation: false } };
}

export interface Segmenter {
  id: string; version: string;
  segment(mesh: MeshData, signal: AbortSignal): Promise<{ label: string; mesh: MeshData }[]>;
}
/** Built-in credential-free decomposition by mesh connectivity. */
export const connectedComponentSegmenter: Segmenter = {
  id: 'connected-components', version: '1',
  segment: async mesh => connectedComponents(mesh).map((part, i) => ({ label: 'component-' + i, mesh: part })),
};
export interface PartLineage { partId: string; label: string; asset: string; sourceAsset: string; sourceHash: string; triangles: number; segmenter: string; }

/**
 * Optional segmentation (`shape.decompose`). Any segmenter, including an external provider's, can be injected.
 * Failure or geometry loss never drops the original: the result then carries the original asset as a single part.
 */
export function createSegmentationModule(segmenter: Segmenter): ModelingModule {
  const manifest: ModuleManifest = { id: 'segment-' + segmenter.id, version: segmenter.version, protocol: 'hybrid-module/v1', implementation: `segmenter/${segmenter.id}/${segmenter.version}`,
    capability: 'shape.decompose', inputSchema: 'mesh-decompose/v1', outputSchema: 'mesh-parts/v1', representations: ['mesh'], units: ['m', 'cm', 'mm'],
    topologies: ['open-shell', 'closed-solid', 'independent-parts'], derivatives: ['none'], resources: { kind: 'cpu', maxConcurrent: 1 } };
  return { manifest,
    validateConfig: config => requireThat(Object.keys(object(config)).length === 0, 'config_unsupported'),
    validateInput: payload => requireThat(Object.keys(object(payload)).every(k => k === 'minTriangles') , 'decompose_input_unsupported'),
    validateOutput: output => {
      const p = object(output.payload); requireThat(Array.isArray(p.parts) && p.parts.length > 0 && output.assets.length === p.parts.length, 'decompose_output_invalid');
    },
    execute: async (input, _config, context) => {
      requireThat(input.assets.length === 1 && input.assets[0].representation === 'mesh' && input.assets[0].mediaType === MESH_MEDIA_TYPE, 'decompose_requires_one_neutral_mesh');
      const source = input.assets[0], key = assetKey(source), mesh = decodeMesh(await context.assets.read(source, context.signal));
      const minTriangles = Number(object(input.payload).minTriangles ?? 1);
      const whole = (reason: string) => ({ schema: manifest.outputSchema, assets: [source], diagnostics: ['segmentation_failed_original_retained', reason],
        payload: { segmentation: 'failed', reason, parts: [{ partId: 'whole', label: 'whole', asset: key, sourceAsset: key, sourceHash: source.hash, triangles: triangleCount(mesh), segmenter: segmenter.id }] } as unknown as Json });
      let parts: { label: string; mesh: MeshData }[];
      try { parts = await segmenter.segment(mesh, context.signal); }
      catch (error) { context.signal.throwIfAborted(); return whole('segmenter_error:' + (error instanceof Error ? error.message.slice(0, 120) : 'unknown')); }
      if (!Array.isArray(parts) || parts.length === 0) return whole('segmenter_returned_no_parts');
      if (parts.reduce((s, p) => s + triangleCount(p.mesh), 0) !== triangleCount(mesh)) return whole('segmentation_lost_geometry');
      if (parts.some(p => triangleCount(p.mesh) < minTriangles)) return whole('segment_below_minimum');
      const lineage: PartLineage[] = [], assets: AssetRef[] = [];
      for (const [i, part] of parts.entries()) {
        const asset = await context.assets.write(encodeMesh(part.mesh), { mediaType: MESH_MEDIA_TYPE, representation: 'mesh', frame: source.frame, sourceRefs: [key] }, context.signal);
        assets.push(asset); lineage.push({ partId: `${source.id}/part-${i}`, label: part.label, asset: assetKey(asset), sourceAsset: key, sourceHash: source.hash, triangles: triangleCount(part.mesh), segmenter: segmenter.id });
      }
      return { schema: manifest.outputSchema, assets, diagnostics: [], payload: { segmentation: 'succeeded', parts: lineage } as unknown as Json };
    } };
}
