// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Json, type ModelingModule, type ModuleManifest } from '../core/contracts.js';
import { createArchitecturalPatch } from '../core/architectural.js';
import { fingerprint } from '../core/hash.js';
import type { DerivativeDomain } from '../core/surfaces.js';
import { object, snapshot } from '../core/validation.js';

/** Structurally identical to the AiMo parameter definition (the contract lives in @aimo/contracts; no import here). */
export interface RealizedParameter { name: string; label: string; type: 'number'; default: number; minimum: number; maximum: number; unit: string; }
export interface RoofRealization {
  title: string; lane: 'CSharpCode'; template: string; parameters: RealizedParameter[];
  /** Candidate identity, kept separate from any later host ExecutionReport. */
  candidate: { family: 'roof'; evaluator: string; evaluatorHash: string; topologyRevision: string; values: Record<string, number>; hostExecution: 'not_run' };
}
const EVALUATOR = 'hybrid-modeling/architectural-roof/1';
/**
 * Native Rhino output for the roof family: the C# template rebuilds the same degree-2x2 Bezier control net the
 * evaluator uses (as a clamped NURBS of order 3 with knots 0,0,1,1), so realization and evaluator agree by
 * construction. Parameters carry their declared domains; the program runs through the existing parameter-program
 * lane and is never executed by this module.
 */
export function realizeRoof(values: { span: number; depth: number; rise: number }, domains: Record<'span' | 'depth' | 'rise', { min: number; max: number }>, domain: DerivativeDomain, title = 'Hybrid roof'): RoofRealization {
  createArchitecturalPatch({ kind: 'roof', ...values }, domain); // validates the values against the family
  for (const key of ['span', 'depth', 'rise'] as const) requireThat(values[key] >= domains[key].min && values[key] <= domains[key].max, 'parameter_out_of_domain', key);
  const template = [
    'using AiMoCore;',
    'using Rhino.Geometry;',
    '',
    'public class Script_Instance : CSharpScriptInstance',
    '{',
    '    public override ScriptReturnValue Main()',
    '    {',
    '        double span = {{aimo:span}};',
    '        double depth = {{aimo:depth}};',
    '        double rise = {{aimo:rise}};',
    '        // ' + EVALUATOR + ': Bezier 2x2 net, centre weight 4*rise gives midpoint height = rise.',
    '        var surface = NurbsSurface.Create(3, false, 3, 3, 3, 3);',
    '        for (int k = 0; k < 4; k++) { surface.KnotsU[k] = k < 2 ? 0.0 : 1.0; surface.KnotsV[k] = k < 2 ? 0.0 : 1.0; }',
    '        for (int i = 0; i < 3; i++)',
    '            for (int j = 0; j < 3; j++)',
    '                surface.Points.SetPoint(i, j, new Point3d(i * span / 2.0, j * depth / 2.0, i == 1 && j == 1 ? 4.0 * rise : 0.0));',
    '        if (!surface.IsValid) return false;',
    '        Bake(surface);',
    '        return true;',
    '    }',
    '}',
  ].join('\n');
  const parameters: RealizedParameter[] = [
    { name: 'span', label: '跨度', type: 'number', default: values.span, minimum: domains.span.min, maximum: domains.span.max, unit: 'm' },
    { name: 'depth', label: '进深', type: 'number', default: values.depth, minimum: domains.depth.min, maximum: domains.depth.max, unit: 'm' },
    { name: 'rise', label: '矢高', type: 'number', default: values.rise, minimum: domains.rise.min, maximum: domains.rise.max, unit: 'm' },
  ];
  return snapshot({ title, lane: 'CSharpCode', template, parameters,
    candidate: { family: 'roof', evaluator: EVALUATOR, evaluatorHash: fingerprint(template), topologyRevision: domain.topologyRevision, values: { ...values }, hostExecution: 'not_run' } });
}
/** `shape.realize` module wrapper around the roof realization. */
export function createRoofRealizer(): ModelingModule {
  const manifest: ModuleManifest = { id: 'rhino-roof-realizer', version: '1', protocol: 'hybrid-module/v1', implementation: EVALUATOR + '/rhinocommon-csharp',
    capability: 'shape.realize', inputSchema: 'roof-realize/v1', outputSchema: 'parameter-program-request/v1', representations: ['bezier-patch'], units: ['m'],
    topologies: ['open-shell'], derivatives: ['none', 'analytic'], resources: { kind: 'cpu', maxConcurrent: 4 } };
  return { manifest,
    validateConfig: c => requireThat(Object.keys(object(c)).length === 0, 'config_unsupported'),
    validateInput: p => { const v = object(p); requireThat(object(v.values) && object(v.domains), 'realize_input_invalid'); },
    validateOutput: o => requireThat(typeof object(o.payload).template === 'string', 'realize_output_invalid'),
    execute: async (input, _config, context) => {
      context.signal.throwIfAborted(); const p = object(input.payload);
      const r = realizeRoof(p.values as never, p.domains as never, { topologyRevision: String(p.topologyRevision ?? 'roof-t1'), objectiveRevision: 'realize', correspondenceRevision: 'uv' });
      return { schema: manifest.outputSchema, assets: [], payload: r as unknown as Json, diagnostics: ['candidate_not_executed'] };
    } };
}
