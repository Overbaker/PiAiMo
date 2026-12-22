// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { alternateProgramAndGeometry, elevateDegreeU, evaluatePatch, modelAdvisor, patchJacobian, type BezierPatch, type ModelPort, type ProgramAdvisor, type Vec3 } from '../src/core/index.js';

const domain = { topologyRevision: 'roof-2-sections', objectiveRevision: 'fit-1', correspondenceRevision: 'c' };
/** A roof whose long section needs a cubic profile: one extra cross-section beyond the starting program. */
const target: BezierPatch = { ...domain, degreeU: 3, degreeV: 1, points: [
  [0, 0, 0], [0, 8, 0], [10, 0, 6], [10, 8, 6], [20, 0, -1], [20, 8, -1], [30, 0, 0], [30, 8, 0]] };
const reference: Vec3[] = [];
for (let i = 0; i <= 12; i++) for (let j = 0; j <= 3; j++) reference.push(evaluatePatch(target, i / 12, j / 3));
const start: BezierPatch = { ...domain, degreeU: 2, degreeV: 1, points: [[0, 0, 0], [0, 8, 0], [15, 0, 1], [15, 8, 1], [30, 0, 0], [30, 8, 0]] };
const bounds = (p: BezierPatch) => p.points.flatMap((q, i) => {
  const edge = Math.floor(i / (p.degreeV + 1)) === 0 || Math.floor(i / (p.degreeV + 1)) === p.degreeU;
  return edge ? q.map(x => [x, x] as [number, number]) : [[q[0], q[0]], [q[1], q[1]], [-20, 20]] as [number, number][];
});
const scripted = (answers: ('add-section' | 'stop')[], seen: unknown[] = []): ProgramAdvisor => ({
  propose: async input => { seen.push(input); return { proposal: { operation: answers.shift() ?? 'stop', reason: 'residual concentrated mid-span' }, observedModel: { provider: 'scripted', id: 'fixture' } }; } });

test('degree elevation adds a cross-section without changing the surface', () => {
  const up = elevateDegreeU(start, 'roof-3-sections');
  for (const [u, v] of [[0.1, 0.2], [0.5, 0.5], [0.9, 1]]) evaluatePatch(up, u, v).forEach((x, k) => assert.ok(Math.abs(x - evaluatePatch(start, u, v)[k]) < 1e-12));
  assert.throws(() => elevateDegreeU(start, start.topologyRevision), /topology_revision_required/);
});

test('alternation adds a roof section with a new topology revision, rebuilds correspondence, refits and keeps the original version', async () => {
  const seen: unknown[] = [];
  const result = await alternateProgramAndGeometry({ patch: start, reference, tolerance: 1e-5, maxRounds: 3, maxIterations: 3000, bounds }, scripted(["add-section"], seen), new AbortController().signal);
  assert.equal(result.converged, true, JSON.stringify(result.versions.map(v => v.fit.finalLoss)));
  assert.equal(result.versions.length, 2); assert.equal(result.usage.modelCalls, 1);
  const [first, second] = result.versions;
  assert.equal(first.patch.degreeU, 2, 'original version is retained unchanged'); assert.equal(second.patch.degreeU, 3);
  assert.notEqual(second.patch.topologyRevision, first.patch.topologyRevision); assert.notEqual(second.correspondenceRevision, first.correspondenceRevision);
  assert.ok(first.fit.finalLoss > 1e-3 && second.fit.finalLoss <= 1e-5);
  assert.throws(() => patchJacobian(second.patch, 0.5, 0.5, first.patch), /derivative_domain_stale/, 'old derivative domain cannot be used on the new topology');
  // The adviser saw only the current program and measured diagnostics.
  assert.deepEqual(Object.keys(seen[0] as object).sort(), ['diagnostics', 'program']);
});

test('adviser stop keeps the unconverged best version; model profiles switch with identity checks and structured failures', async () => {
  const stopped = await alternateProgramAndGeometry({ patch: start, reference, tolerance: 1e-6, maxRounds: 3, maxIterations: 200, bounds }, scripted(['stop']), new AbortController().signal);
  assert.equal(stopped.stopReason, 'advisor_stop'); assert.equal(stopped.converged, false); assert.equal(stopped.versions.length, 1);
  const calls: string[] = [];
  const port = (reply: (id: string) => { output: unknown; observed: string }): ModelPort => ({ complete: async request => { calls.push(request.id); const r = reply(request.id);
    return { output: r.output as never, observedModel: { provider: request.provider, id: r.observed } }; } });
  const good = port(id => ({ output: { operation: 'add-section', reason: 'r' }, observed: id }));
  for (const model of ['profile-a/strong', 'profile-b/fast']) {
    const advice = await modelAdvisor(good, { provider: 'fixture', model, instruction: 'Adjust sections from diagnostics only' }).propose({ program: { topologyRevision: 't', sectionsU: 3, sectionsV: 2 }, diagnostics: { loss: 1, tolerance: 0, reason: 'budget', residualByUBand: [0, 1, 1, 0] } }, new AbortController().signal);
    assert.equal(advice.observedModel.id, model); assert.equal(advice.proposal.operation, 'add-section');
  }
  assert.deepEqual(calls, ['profile-a/strong', 'profile-b/fast']);
  const input = { program: { topologyRevision: 't', sectionsU: 3, sectionsV: 2 }, diagnostics: { loss: 1, tolerance: 0, reason: 'budget' as const, residualByUBand: [] } };
  await assert.rejects(() => modelAdvisor(port(() => ({ output: { operation: 'add-section', reason: 'r' }, observed: 'other' })), { provider: 'fixture', model: 'm', instruction: '' }).propose(input, new AbortController().signal), /model_identity_mismatch/);
  await assert.rejects(() => modelAdvisor(port(id => ({ output: { operation: 'rewrite-everything' }, observed: id })), { provider: 'fixture', model: 'm', instruction: '' }).propose(input, new AbortController().signal), /program_output_invalid/);
  await assert.rejects(() => modelAdvisor(port(id => ({ output: 'free text', observed: id })), { provider: 'fixture', model: 'm', instruction: '' }).propose(input, new AbortController().signal), /program_output_invalid/);
});
