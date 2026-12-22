// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

/** Evidence math only. Receipt provenance and independent quality reviews require external audit. */
const classes = ['canvas', 'parameterized-rhino', 'constraint-generation', 'novel-design'];
const dimensions = ['intent', 'hardConstraints', 'geometry', 'editability', 'visual'];
const requireValue = (value, message) => { if (!value) throw new Error(message); };
const identity = value => typeof value === 'string' && value.trim().length > 0;
// Callers freeze this independent plan before submission; never construct it from observed runs.
// Digest/time checks bind supplied evidence internally; independent audit still proves when it was frozen.
const canonicalJson = value => JSON.stringify(value === null || typeof value !== 'object' ? value
  : Array.isArray(value) ? value.map(item => JSON.parse(canonicalJson(item)))
    : Object.fromEntries(Object.keys(value).sort().map(key => [key, JSON.parse(canonicalJson(value[key]))])));
export const generationComparisonManifestDigest = manifest => createHash('sha256').update(canonicalJson(manifest)).digest('hex');
const pairBindings = ['inputDigest', 'environmentDigest', 'qualityDigest', 'workloadClass', 'cache'];
const armBindings = ['runId', 'modelIdentity', 'sourceRevision'];
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null; };

export function evaluateGenerationSpeedup(input) {
  requireValue(input?.version === 1 && Array.isArray(input.runs), 'Invalid generation comparison');
  requireValue(identity(input.baseline) && identity(input.candidate) && input.baseline !== input.candidate, 'Distinct baseline and candidate required');
  requireValue(['component', 'end-to-end'].includes(input.scope) && ['synthetic', 'measured'].includes(input.evidence), 'Explicit scope and evidence required');
  const ids = new Set(), pairs = new Map();
  for (const run of input.runs) {
    requireValue(identity(run.runId) && !ids.has(run.runId), 'Missing or duplicate run'); ids.add(run.runId);
    requireValue([input.baseline, input.candidate].includes(run.configuration) && identity(run.pairId), 'Invalid pair/configuration');
    requireValue(classes.includes(run.workloadClass), 'Unknown workload class');
    for (const key of ['inputDigest', 'environmentDigest', 'qualityDigest', 'modelIdentity', 'sourceRevision']) requireValue(identity(run[key]), `Missing ${key}`);
    requireValue(['cold', 'warm'].includes(run.cache), 'Cache state required');
    requireValue(Number.isFinite(run.acceptedAt) && run.acceptedAt >= 0, 'Invalid admission time');
    requireValue(run.finishedAt === undefined || Number.isFinite(run.finishedAt) && run.finishedAt > run.acceptedAt, 'Invalid completion time');
    requireValue(['succeeded', 'failed', 'cancelled', 'unfinished'].includes(run.outcome), 'Explicit outcome required');
    const quality = run.quality;
    requireValue(quality && dimensions.every(key => ['pass', 'fail', 'not-applicable'].includes(quality[key])), 'Quality dimensions required');
    requireValue(quality.intent !== 'not-applicable' && quality.hardConstraints !== 'not-applicable', 'Intent and constraints always apply');
    if (run.workloadClass !== 'canvas') requireValue(['geometry', 'editability', 'visual'].every(key => quality[key] !== 'not-applicable'), 'Design quality cannot be omitted');
    const pair = pairs.get(run.pairId) ?? {};
    requireValue(!pair[run.configuration], 'Duplicate configuration/pair'); pair[run.configuration] = run; pairs.set(run.pairId, pair);
  }
  const rows = [], problems = [];
  const manifest = input.expectedManifest, expectedPairs = new Map(), expectedRunIds = new Set();
  if (!manifest) problems.push('missing-expected-manifest');
  else {
    requireValue(manifest.version === 1 && Array.isArray(manifest.pairs) && manifest.pairs.length > 0, 'Invalid expected manifest');
    requireValue(Number.isFinite(manifest.frozenAt) && manifest.frozenAt >= 0, 'Invalid manifest freeze time');
    if (['baseline', 'candidate', 'scope'].some(key => manifest[key] !== input[key])) problems.push('manifest-comparison-mismatch');
    if (generationComparisonManifestDigest(manifest) !== input.manifestDigest) problems.push('manifest-digest-mismatch');
    if (input.runs.some(run => manifest.frozenAt > run.acceptedAt)) problems.push('manifest-not-pre-frozen');
    for (const pair of manifest.pairs) {
      requireValue(identity(pair.pairId) && !expectedPairs.has(pair.pairId), 'Missing or duplicate expected pair');
      requireValue(classes.includes(pair.workloadClass) && ['cold', 'warm'].includes(pair.cache), 'Invalid expected stratum');
      for (const key of ['inputDigest', 'environmentDigest', 'qualityDigest']) requireValue(identity(pair[key]), `Missing expected ${key}`);
      requireValue(pair.arms && Object.keys(pair.arms).length === 2
        && [input.baseline, input.candidate].every(configuration => Object.hasOwn(pair.arms, configuration)), 'Expected pair must declare both exact arms');
      for (const configuration of [input.baseline, input.candidate]) {
        const arm = pair.arms[configuration];
        requireValue(arm && armBindings.every(key => identity(arm[key])) && !expectedRunIds.has(arm.runId), 'Invalid or duplicate expected arm identity');
        expectedRunIds.add(arm.runId);
      }
      expectedPairs.set(pair.pairId, pair);
      const observed = pairs.get(pair.pairId);
      if (!observed) { problems.push(`missing-pair:${pair.pairId}`); continue; }
      for (const configuration of [input.baseline, input.candidate]) {
        const run = observed[configuration];
        if (run && (pairBindings.some(key => run[key] !== pair[key]) || armBindings.some(key => run[key] !== pair.arms[configuration][key]))) {
          problems.push(`manifest-binding-mismatch:${pair.pairId}:${configuration}`);
        }
      }
    }
    for (const id of pairs.keys()) if (!expectedPairs.has(id)) problems.push(`unexpected-pair:${id}`);
  }
  const passed = run => run.outcome === 'succeeded' && run.finishedAt !== undefined && identity(run.completionReceipt)
    && !dimensions.some(key => run.quality[key] === 'fail')
    && (run.quality.visual === 'not-applicable' || identity(run.quality.reviewId) && run.quality.reviewKind === 'independent-blind');
  // Keep observed failures even when their partner is absent or the pair is incomparable/unexpected.
  const failedRuns = input.runs.filter(run => !passed(run)).map(run => ({ runId: run.runId, pairId: run.pairId, configuration: run.configuration, outcome: run.outcome }));
  for (const [id, pair] of pairs) {
    const a = pair[input.baseline], b = pair[input.candidate];
    if (!a || !b) { problems.push(`missing-pair:${id}`); continue; }
    if (pairBindings.some(key => a[key] !== b[key])) { problems.push(`incomparable:${id}`); continue; }
    const baselinePassed = passed(a), candidatePassed = passed(b);
    rows.push({ pairId: id, workloadClass: a.workloadClass, cache: a.cache, baselinePassed, candidatePassed,
      baselineMs: a.finishedAt === undefined ? null : a.finishedAt - a.acceptedAt,
      candidateMs: b.finishedAt === undefined ? null : b.finishedAt - b.acceptedAt,
      speedup: baselinePassed && candidatePassed ? (a.finishedAt - a.acceptedAt) / (b.finishedAt - b.acceptedAt) : null });
  }
  const strata = classes.flatMap(workloadClass => ['cold', 'warm'].map(cache => {
    const values = rows.filter(row => row.workloadClass === workloadClass && row.cache === cache);
    const complete = values.length >= 3 && values.every(row => row.baselinePassed && row.candidatePassed);
    const baselineP95 = percentile(values.flatMap(row => row.baselineMs === null ? [] : [row.baselineMs]), .95);
    const candidateP95 = percentile(values.flatMap(row => row.candidateMs === null ? [] : [row.candidateMs]), .95);
    const medianSpeedup = percentile(values.flatMap(row => row.speedup === null ? [] : [row.speedup]), .5);
    const p95Speedup = baselineP95 && candidateP95 ? baselineP95 / candidateP95 : null;
    return { workloadClass, cache, count: values.length, complete, medianSpeedup, p95Speedup,
      tenfold: complete && medianSpeedup >= 10 && p95Speedup >= 10 };
  }));
  const provenance = input.evidence === 'measured' && identity(input.auditId) && identity(input.manifestDigest);
  const eligible = input.scope === 'end-to-end' && provenance && !problems.length && strata.every(value => value.complete);
  return { scope: input.scope, evidence: input.evidence, totalRuns: input.runs.length, pairedRuns: rows.length,
    failedCandidatePairs: new Set(failedRuns.filter(run => run.configuration === input.candidate).map(run => run.pairId)).size, failedRuns, problems, strata, rows,
    qualityNoRegression: eligible && rows.every(row => row.candidatePassed),
    acceptance: !eligible ? 'insufficient_evidence' : strata.every(value => value.tenfold) ? 'passed' : 'failed',
    universalGuarantee: false };
}
