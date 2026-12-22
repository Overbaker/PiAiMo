// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGenerationSpeedup, generationComparisonManifestDigest } from '../generation-speedup-evaluation.mjs';

// Build the independent plan first; observations are generated from it only for this math fixture.
function fixture(repeats = 3) {
  const baseline = 'astra', candidate = 'candidate', scope = 'end-to-end';
  const expectedManifest = { version: 1, frozenAt: 50, baseline, candidate, scope, pairs: [] };
  for (const workloadClass of ['canvas', 'parameterized-rhino', 'constraint-generation', 'novel-design']) for (const cache of ['cold', 'warm']) for (let i = 0; i < repeats; i++) {
    const pairId = `${workloadClass}:${cache}:${i}`;
    expectedManifest.pairs.push({ pairId, workloadClass, cache, inputDigest: pairId, environmentDigest: 'env', qualityDigest: 'quality',
      arms: Object.fromEntries([baseline, candidate].map(configuration => [configuration, { runId: `${configuration}:${pairId}`, modelIdentity: configuration, sourceRevision: 'revision' }])) });
  }
  const manifestDigest = generationComparisonManifestDigest(expectedManifest);
  const runs = expectedManifest.pairs.flatMap(pair => [baseline, candidate].map(configuration => ({
    runId: pair.arms[configuration].runId, pairId: pair.pairId, configuration, workloadClass: pair.workloadClass, cache: pair.cache,
    inputDigest: pair.inputDigest, environmentDigest: pair.environmentDigest, qualityDigest: pair.qualityDigest,
    modelIdentity: pair.arms[configuration].modelIdentity, sourceRevision: pair.arms[configuration].sourceRevision,
    acceptedAt: 100, finishedAt: configuration === baseline ? 10100 : 600, outcome: 'succeeded', completionReceipt: pair.pairId,
    quality: { intent: 'pass', hardConstraints: 'pass', geometry: 'pass', editability: 'pass', visual: 'pass', reviewKind: 'independent-blind', reviewId: 'review' },
  })));
  return { version: 1, baseline, candidate, scope, evidence: 'measured', auditId: 'synthetic-test-of-math-only', manifestDigest, expectedManifest, runs };
}
test('paired math accepts a complete supplied audit with all applicable quality checks, without universal claim', () => {
  const report = evaluateGenerationSpeedup(fixture()); assert.equal(report.acceptance, 'passed'); assert.equal(report.universalGuarantee, false);
});
test('component timing or synthetic evidence cannot claim whole-generation success', () => {
  for (const change of [{ scope: 'component' }, { evidence: 'synthetic' }, { auditId: '' }]) assert.equal(evaluateGenerationSpeedup({ ...fixture(), ...change }).acceptance, 'insufficient_evidence');
});
test('fast invalid, cancelled, unfinished or self-reviewed results remain unaccepted', () => {
  for (const mutation of [r => r.quality.hardConstraints = 'fail', r => r.outcome = 'cancelled', r => delete r.finishedAt, r => r.quality.reviewKind = 'self']) {
    const input = fixture(); mutation(input.runs.find(run => run.configuration === 'candidate'));
    const report = evaluateGenerationSpeedup(input); assert.notEqual(report.acceptance, 'passed'); assert.equal(report.failedCandidatePairs, 1);
  }
});
test('missing/mismatched pairs and absent workload classes cannot disappear from the comparison', () => {
  const input = fixture(); input.runs.pop(); assert.deepEqual(evaluateGenerationSpeedup(input).problems, ['missing-pair:novel-design:warm:2']);
  const mismatch = fixture(); mismatch.runs[1].inputDigest = 'other'; assert(evaluateGenerationSpeedup(mismatch).problems.includes('incomparable:canvas:cold:0'));
  assert.equal(evaluateGenerationSpeedup({ ...fixture(), runs: fixture().runs.filter(run => run.workloadClass === 'canvas') }).acceptance, 'insufficient_evidence');
});
test('quality-complete fivefold speedup is still below the requested target', () => {
  const input = fixture(); for (const run of input.runs) if (run.configuration === 'candidate') run.finishedAt = 2100;
  assert.equal(evaluateGenerationSpeedup(input).acceptance, 'failed');
});
test('identity, time and geometry omissions are invalid evidence', () => {
  for (const mutation of [i => i.runs.push(i.runs[0]), i => i.runs[0].finishedAt = 0, i => i.runs.find(r => r.workloadClass === 'novel-design').quality.geometry = 'not-applicable']) {
    const input = fixture(); mutation(input); assert.throws(() => evaluateGenerationSpeedup(input));
  }
});

test('legacy reports without an independent frozen expected manifest remain readable but cannot qualify', () => {
  const input = fixture(); delete input.expectedManifest;
  const report = evaluateGenerationSpeedup(input);
  assert.equal(report.acceptance, 'insufficient_evidence'); assert(report.problems.includes('missing-expected-manifest'));
  assert.equal(report.pairedRuns, 24); assert.equal(report.qualityNoRegression, false);
});
test('a whole missing pair cannot disappear while three successful pairs remain in the stratum', () => {
  const input = fixture(4), dropped = 'canvas:cold:3';
  input.runs = input.runs.filter(run => run.pairId !== dropped);
  const report = evaluateGenerationSpeedup(input);
  assert.equal(report.acceptance, 'insufficient_evidence'); assert(report.problems.includes(`missing-pair:${dropped}`));
  assert.equal(report.strata.find(row => row.workloadClass === 'canvas' && row.cache === 'cold').count, 3);
});
test('extra and replacement pairs do not qualify even when counts and both arms remain complete', () => {
  for (const replace of [false, true]) {
    const input = fixture(4), extra = input.runs.filter(run => run.pairId === 'canvas:cold:3').map(run => ({ ...run, pairId: 'unexpected', runId: 'extra:' + run.runId }));
    if (replace) input.runs = input.runs.filter(run => run.pairId !== 'canvas:cold:3');
    input.runs.push(...extra);
    const report = evaluateGenerationSpeedup(input);
    assert.equal(report.acceptance, 'insufficient_evidence'); assert(report.problems.includes('unexpected-pair:unexpected'));
    if (replace) assert(report.problems.includes('missing-pair:canvas:cold:3'));
  }
});
test('matching actual arms cannot substitute frozen identities, inputs, criteria or strata', () => {
  for (const [key, value] of Object.entries({ runId: 'replacement-run', modelIdentity: 'other-model', sourceRevision: 'other-source', inputDigest: 'other-input', environmentDigest: 'other-env', qualityDigest: 'other-quality', workloadClass: 'novel-design', cache: 'warm' })) {
    const input = fixture(4); for (const run of input.runs.filter(run => run.pairId === 'canvas:cold:3')) run[key] = key === 'runId' ? run.configuration + ':' + value : value;
    const report = evaluateGenerationSpeedup(input);
    assert.equal(report.acceptance, 'insufficient_evidence', key); assert(report.problems.some(problem => problem.startsWith('manifest-binding-mismatch:')), key);
  }
});
test('manifest digest, comparison identity and freeze time must bind before the earliest admitted run', () => {
  for (const [mutate, problem] of [
    [input => input.manifestDigest = 'historical-unbound', 'manifest-digest-mismatch'],
    [input => { input.expectedManifest.frozenAt = 101; input.manifestDigest = generationComparisonManifestDigest(input.expectedManifest); }, 'manifest-not-pre-frozen'],
    [input => { input.expectedManifest.candidate = 'replaced'; input.manifestDigest = generationComparisonManifestDigest(input.expectedManifest); }, 'manifest-comparison-mismatch'],
    [input => input.expectedManifest.pairs[0].inputDigest = 'edited-after-freeze', 'manifest-digest-mismatch'],
  ]) {
    const input = fixture(); mutate(input); const report = evaluateGenerationSpeedup(input);
    assert.equal(report.acceptance, 'insufficient_evidence'); assert(report.problems.includes(problem), problem);
  }
  const reordered = fixture(); reordered.expectedManifest = Object.fromEntries(Object.entries(reordered.expectedManifest).reverse());
  assert.equal(evaluateGenerationSpeedup(reordered).acceptance, 'passed', 'equivalent JSON key order preserves the canonical digest');
});
test('duplicate expected pairs, duplicate arm identities or incomplete arm sets are invalid', () => {
  for (const mutate of [input => input.expectedManifest.pairs.push(input.expectedManifest.pairs[0]),
    input => input.expectedManifest.pairs[1].arms.astra.runId = input.expectedManifest.pairs[0].arms.astra.runId,
    input => delete input.expectedManifest.pairs[0].arms.candidate]) {
    const input = fixture(); mutate(input); assert.throws(() => evaluateGenerationSpeedup(input));
  }
});
test('observed failures remain reported when the counterpart is missing or the pair is incomparable', () => {
  for (const mismatch of [false, true]) {
    const input = fixture(4), candidate = input.runs.find(run => run.configuration === 'candidate'); candidate.outcome = 'failed';
    if (mismatch) candidate.inputDigest = 'bad-input';
    else input.runs = input.runs.filter(run => run.runId !== 'astra:canvas:cold:0');
    const report = evaluateGenerationSpeedup(input);
    assert.equal(report.acceptance, 'insufficient_evidence'); assert.equal(report.failedCandidatePairs, 1);
    assert.deepEqual(report.failedRuns, [{ runId: candidate.runId, pairId: candidate.pairId, configuration: candidate.configuration, outcome: 'failed' }]);
  }
});
