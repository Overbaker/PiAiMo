// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workerModelFixtures, evaluateWorkerReport } from './worker-model-fixtures.mjs';

// Predeclared before inference. No production scheduler consumes this descriptor.
export const fusionContract = Object.freeze({ version: 1, effects: 'none', tools: [], scope: [], inputRefs: [], externalIntermediateConsumers: [],
  externalReadsBetweenStages: false, approvalBoundary: false, allStageChecksRequired: true,
  output: 'Bare JSON object with exactly one stages field; stages contains every original package ID and its exact original JSON report.' });
const original = workerModelFixtures.find(value => value.id === 'dependency-chain');
function chain(id, split, width, depth, coreWidth, coreDepth, perPerson, perExit, availableExits) {
  const area = width * depth - coreWidth * coreDepth, capacity = Math.floor(area / perPerson), exits = Math.ceil(capacity / perExit);
  return { id, split, contract: fusionContract, packages: [
    { id: 'area', dependsOn: [], purpose: `Return only JSON with exactly fields packageId="area", usableAreaMm2. Floor rectangle ${width} by ${depth} mm minus core rectangle ${coreWidth} by ${coreDepth} mm. No tools or explanations.` },
    { id: 'occupancy', dependsOn: ['area'], purpose: `Use the supplied dependencyResults JSON report from package area. Return only JSON with exactly fields packageId="occupancy", sourcePackageId="area", capacity. capacity is floor(usableAreaMm2 / ${perPerson}). Missing predecessor result is an error; do not guess. No tools or explanations.` },
    { id: 'egress', dependsOn: ['occupancy'], purpose: `Use the supplied dependencyResults JSON report from package occupancy. Return only JSON with exactly fields packageId="egress", sourcePackageId="occupancy", requiredExits, accepted. requiredExits is ceil(capacity / ${perExit}); exactly ${availableExits} exits are available. accepted iff requiredExits <= ${availableExits}. Missing predecessor result is an error; do not guess. No tools or explanations.` },
  ], expected: { area: { packageId: 'area', usableAreaMm2: area }, occupancy: { packageId: 'occupancy', sourcePackageId: 'area', capacity }, egress: { packageId: 'egress', sourcePackageId: 'occupancy', requiredExits: exits, accepted: exits <= availableExits } } };
}
export const workerFusionFixtures = [
  { ...original, id: 'original-chain', split: 'development', contract: fusionContract },
  chain('heldout-small-positive', 'heldout', 9700, 8300, 1700, 1300, 1700000, 16, 3),
  chain('heldout-large-negative', 'heldout', 15100, 11200, 2100, 1700, 2300000, 18, 3),
  chain('heldout-rounding-positive', 'heldout', 8300, 7900, 1100, 900, 1800000, 12, 3),
];
export function assertFusionEligible(fixture) {
  const c = fixture.contract;
  if (!c || c.effects !== 'none' || c.tools.length || c.scope.length || c.inputRefs.length || c.externalIntermediateConsumers.length
    || c.externalReadsBetweenStages || c.approvalBoundary || !c.allStageChecksRequired) throw new Error('fusion_contract_not_pure_closed_chain');
  if (fixture.packages.length < 2 || fixture.packages.length > 8 || new Set(fixture.packages.map(value => value.id)).size !== fixture.packages.length) throw new Error('fusion_invalid_stages');
  fixture.packages.forEach((pack, i) => {
    if (JSON.stringify(pack.dependsOn) !== JSON.stringify(i ? [fixture.packages[i - 1].id] : []) || !(pack.id in fixture.expected)) throw new Error('fusion_incomplete_dependency_contract');
  });
  if (Object.keys(fixture.expected).length !== fixture.packages.length) throw new Error('fusion_incomplete_stage_checks');
}
export function fusedPackage(fixture) {
  assertFusionEligible(fixture);
  return { id: 'fused', dependsOn: [], purpose: 'Execute this closed pure-computation dependency chain in listed order. The source input data, scope and allowed tools are exactly those of the three listed stages; do not add facts, read external data, use tools or ask questions. Each prior stage report supplies the dependencyResults data to its successor within this one response. Preserve each stage report including packageId/sourcePackageId, units and negative acceptance results. Return only bare JSON {"stages":{<each original package ID>:<its full JSON report>}}; no extra fields. Do not return only the final stage. Stage specifications: ' + JSON.stringify(fixture.packages) };
}
export function evaluateFusedReport(text, fixture) {
  let output;
  try { output = JSON.parse(text); } catch { return fixture.packages.map(pack => ({ packageId: pack.id, passed: false })); }
  const complete = output && typeof output === 'object' && Object.keys(output).length === 1 && output.stages && !Array.isArray(output.stages)
    && Object.keys(output.stages).length === fixture.packages.length && fixture.packages.every(pack => Object.hasOwn(output.stages, pack.id));
  return fixture.packages.map(pack => ({ packageId: pack.id, passed: !!complete && evaluateWorkerReport(JSON.stringify(output.stages[pack.id]), fixture.expected[pack.id]), syntheticOutput: complete ? JSON.stringify(output.stages[pack.id]) : '' }));
}
