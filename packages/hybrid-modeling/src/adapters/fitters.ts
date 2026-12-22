// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Json, type ModelingModule, type ModuleManifest } from '../core/contracts.js';
import { fitBezierPatch, validateFit, validatePatch, type PatchFitInput, type FitResult } from '../core/surfaces.js';
import { object } from '../core/validation.js';

export function createPatchFitter(method: FitResult['method']): ModelingModule {
  const manifest: ModuleManifest = { id: `bezier-${method}`, version: '1', protocol: 'hybrid-module/v1', implementation: `hybrid-modeling/${method}/1`,
    capability: 'shape.fit.geometry', inputSchema: 'patch-fit/v1', outputSchema: 'patch-fit-result/v1',
    representations: ['bezier-patch'], units: ['m','cm','mm'], topologies: ['open-shell'],
    derivatives: method === 'analytic-gradient' ? ['analytic','none'] : ['none'], resources: { kind: 'cpu', maxConcurrent: 1 } };
  return { manifest,
    validateInput: payload => validateFit(payload as unknown as PatchFitInput),
    validateConfig: config => requireThat(Object.keys(object(config)).length === 0, 'config_unsupported'),
    validateOutput: output => {
      const result = output.payload as unknown as FitResult; validatePatch(result.patch);
      requireThat(Number.isFinite(result.finalLoss) && result.finalLoss >= 0 && result.finalLoss <= result.initialLoss, 'invalid_fit_result');
    },
    execute: async (input, _config, context) => ({ schema: manifest.outputSchema, assets: [], diagnostics: [],
      payload: fitBezierPatch(input.payload as unknown as PatchFitInput, method, context.signal) as unknown as Json }),
  };
}
/** The caller injects a model port. There is no dependency on a particular agent SDK. */
export function createProgramFitter(id = 'llm-program-fitter'): ModelingModule {
  return {
    manifest: { id, version: '1', protocol: 'hybrid-module/v1', implementation: 'hybrid-modeling/program-port/1', capability: 'shape.fit.program',
      inputSchema: 'program-fit/v1', outputSchema: 'program-candidate/v1', representations: ['parameter-program'], units: ['m','cm','mm'],
      topologies: ['open-shell','closed-solid','independent-parts'], derivatives: ['none'], resources: { kind: 'remote', maxConcurrent: 1 } },
    validateConfig: config => {
      const c = object(config); requireThat(typeof c.provider === 'string' && c.provider.length > 0 && typeof c.model === 'string' && c.model.length > 0 && typeof c.instruction === 'string', 'model_profile_invalid');
      requireThat(Object.keys(c).every(k => ['provider','model','instruction'].includes(k)), 'config_unsupported');
    },
    validateInput: payload => {
      const p = object(payload); requireThat(typeof p.program === 'string' && Array.isArray(p.diagnostics), 'program_input_invalid');
      requireThat(Object.keys(p).every(k => ['program','diagnostics'].includes(k)), 'program_input_invalid');
    },
    validateOutput: output => { const p = object(output.payload); requireThat(typeof p.program === 'string' && p.program.length > 0, 'program_output_invalid'); },
    execute: async (input, config, context) => {
      requireThat(context.model, 'model_port_unavailable'); const c = object(config);
      const result = await context.model.complete({ provider: c.provider as string, id: c.model as string, instruction: c.instruction as string, input: input.payload }, context.signal);
      requireThat(result.observedModel.provider === c.provider && result.observedModel.id === c.model, 'model_identity_mismatch');
      return { schema: 'program-candidate/v1', payload: result.output, observedModel: result.observedModel, assets: [], diagnostics: ['candidate_not_executed'] };
    },
  };
}
