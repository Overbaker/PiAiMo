// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Json, type ModelingModule, type ModuleManifest } from '../core/contracts.js';
import { verifyProfile, type EvaluationProfile } from '../core/evaluation.js';
import { MESH_MEDIA_TYPE, decodeMesh } from '../core/mesh.js';
import { object } from '../core/validation.js';
/** A remote/isolated implementation can be replaced without importing its runtime into core. */
export function createComputeModule(manifest: ModuleManifest, operation: string,
  validateInput: (payload: Json) => void, validateResult: (payload: Json) => void): ModelingModule {
  return {
    manifest,
    validateInput,
    validateConfig: config => requireThat(config !== null && typeof config === 'object' && !Array.isArray(config) && Object.keys(config).length === 0, 'config_unsupported'),
    validateOutput: output => validateResult(output.payload),
    execute: async (input, _config, context) => {
      requireThat(context.compute, 'compute_port_unavailable');
      const payload = await context.compute.execute(operation, input.payload, context.signal);
      return { schema: manifest.outputSchema, payload, assets: [], diagnostics: [] };
    },
  };
}

/**
 * Independent geometric evaluation (`shape.evaluate`) of a candidate neutral mesh (assets[1]) against a reference
 * neutral mesh (assets[0]) under a frozen profile, run by the isolated compute port. A generated mesh is evaluated by
 * the same evaluator as any other candidate; the generator's own success is never taken as evidence.
 */
export function createGeometryEvaluationModule(maxConcurrent = 1): ModelingModule {
  const manifest: ModuleManifest = { id: 'isolated-geometry-evaluation', version: '1', protocol: 'hybrid-module/v1', implementation: 'managed-compute/evaluate-geometry/1',
    capability: 'shape.evaluate', inputSchema: 'mesh-evaluate/v1', outputSchema: 'evaluation-result/v1', representations: ['mesh'], units: ['m', 'cm', 'mm'],
    topologies: ['open-shell', 'closed-solid', 'independent-parts'], derivatives: ['none'], resources: { kind: 'cpu', maxConcurrent } };
  return { manifest,
    validateConfig: config => requireThat(Object.keys(object(config)).length === 0, 'config_unsupported'),
    validateInput: payload => {
      const p = object(payload); requireThat(Object.keys(p).every(k => k === 'profile' || k === 'candidateId'), 'evaluate_input_unsupported');
      verifyProfile(p.profile as unknown as EvaluationProfile);
    },
    validateOutput: output => { const p = object(output.payload); requireThat(typeof p.passed === 'boolean' && Array.isArray(p.metrics), 'evaluation_output_invalid'); },
    execute: async (input, _config, context) => {
      requireThat(context.compute, 'compute_port_unavailable');
      requireThat(input.assets.length === 2 && input.assets.every(a => a.mediaType === MESH_MEDIA_TYPE), 'evaluate_requires_reference_and_candidate_meshes');
      const [reference, candidate] = input.assets, p = object(input.payload);
      const payload = await context.compute.execute('evaluate-geometry', { profile: p.profile,
        reference: decodeMesh(await context.assets.read(reference, context.signal)) as unknown as Json,
        candidate: decodeMesh(await context.assets.read(candidate, context.signal)) as unknown as Json,
        candidateId: typeof p.candidateId === 'string' ? p.candidateId : `${candidate.id}@${candidate.version}` }, context.signal);
      return { schema: manifest.outputSchema, payload, assets: [], diagnostics: [] };
    } };
}
