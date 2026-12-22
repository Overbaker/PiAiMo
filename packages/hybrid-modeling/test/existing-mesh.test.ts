// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridModuleRegistry, boxMesh, createArchitecturalPatch, decodeMesh, fitBezierPatch, mergeMeshes, object, patchFitFromMesh, patchMesh, type Json, type ModelingInput } from '../src/core/index.js';
import { assetKey, connectedComponentSegmenter, createSegmentationModule, importExistingMesh, type PartLineage } from '../src/adapters/index.js';
import { context, frame } from './helpers.js';

const roof = patchMesh(createArchitecturalPatch({ kind: 'roof', span: 20, depth: 12, rise: 3 }, { topologyRevision: 'r', objectiveRevision: 'o', correspondenceRevision: 'c' }), 10);
const decomposeInput = (asset: ModelingInput['assets'][number]): ModelingInput => ({ schema: 'mesh-decompose/v1', assets: [asset], representation: 'mesh', unit: 'm', topology: 'independent-parts',
  derivative: 'none', baselineRevision: 'b1', intentRevision: 'i1', partIds: ['site'], interfaceRevision: 'if1', evaluationProfile: 'e1', payload: {} });

test('an existing mesh bypasses generation: segment, trace lineage and fit downstream without any provider', async () => {
  const ctx = context(), registry = new HybridModuleRegistry();
  const { asset, provenance } = await importExistingMesh(ctx.assets, mergeMeshes([roof, boxMesh([0, 20, 0], [8, 28, 6])]), { frame, source: 'survey-2026-09.obj', authorizedBy: 'user:han' }, ctx.signal);
  assert.equal(provenance.countsAsGenerationImplementation, false); assert.equal(provenance.generator, null);
  assert.equal(registry.discover().filter(m => m.capability === 'shape.generate').length, 0, 'no generator or credential is registered');
  registry.register(createSegmentationModule(connectedComponentSegmenter)); registry.select('shape.decompose', { moduleId: 'segment-connected-components', version: '1', config: {} });
  const output = await registry.bind('shape.decompose', decomposeInput(asset)).execute(ctx);
  const parts = object(output.payload).parts as unknown as PartLineage[];
  assert.equal(parts.length, 2); assert.ok(parts.every(p => p.sourceAsset === assetKey(asset) && p.sourceHash === asset.hash));
  assert.ok(output.assets.every(a => a.sourceRefs.includes(assetKey(asset))));
  const roofPart = decodeMesh(await ctx.assets.read(output.assets[0], ctx.signal));
  const fit = patchFitFromMesh(roofPart, 2, 2, { topologyRevision: 'roof-from-survey', objectiveRevision: 'fit-1', correspondenceRevision: 'plan-uv' }, { maxIterations: 3000 });
  const result = fitBezierPatch(fit, 'analytic-gradient');
  assert.ok(result.finalLoss < 1e-6 && result.finalLoss < result.initialLoss, `fit ${result.initialLoss} -> ${result.finalLoss}`);
});

test('segmentation failure or geometry loss keeps the original asset as one traceable part', async () => {
  const ctx = context(), { asset } = await importExistingMesh(ctx.assets, roof, { frame, source: 'upload.obj', authorizedBy: 'user:han' }, ctx.signal);
  for (const segment of [async () => { throw new Error('remote segmenter 503'); }, async () => [{ label: 'half', mesh: { positions: roof.positions, indices: roof.indices.slice(0, 30) } }], async () => []]) {
    const registry = new HybridModuleRegistry(); registry.register(createSegmentationModule({ id: 'external', version: '1', segment }));
    registry.select('shape.decompose', { moduleId: 'segment-external', version: '1', config: {} });
    const output = await registry.bind('shape.decompose', decomposeInput(asset)).execute(ctx);
    assert.deepEqual(output.assets, [asset]); assert.equal(output.diagnostics[0], 'segmentation_failed_original_retained');
    const [part] = object(output.payload).parts as unknown as PartLineage[]; assert.equal(part.asset, assetKey(asset)); assert.equal(part.triangles, roof.indices.length / 3);
  }
  await assert.rejects(importExistingMesh(ctx.assets, roof, { frame, source: '', authorizedBy: 'user:han' }, ctx.signal), /existing_mesh_authorization_required/);
  void ({} as Json);
});
