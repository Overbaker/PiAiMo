// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, parseJson } from '@aimo/contracts';
import type { TargetAddress } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { Store, id } from '../src/store.js';
import { WorkflowFailures } from '../src/workflow-blockers.js';
import { admissionAncestry, continuationChain, continuationFacts, continuationProjection, estimateTokens, serializeProjection, PROJECTION_TOKEN_LIMIT } from '../src/continuation-evidence.js';

/** 3.10 / 3.11 / 3.15: explicit ancestry, projection completeness under the budget, and serialization round-trip. */
function prng(seed: number): () => number {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const scope = { principalId: 'u', projectId: 'p', conversationId: 'c' };
function runRecord(intent: string, at: number, ancestry: Partial<RunRecord['run']> = {}, runId = id()): RunRecord {
  return { principalId: scope.principalId, projectId: scope.projectId, run: { runId, conversationId: scope.conversationId, phase: 'terminal', outcome: 'failed', acceptedAt: new Date(Date.UTC(2026, 8, 24, 8, 0, at)).toISOString(), revision: 1, eventCursor: 0, frozenInput: { intent }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false }, ...ancestry } } as unknown as RunRecord;
}
const target = (): TargetAddress => ({ kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() } as TargetAddress);
function execution(runId: string, kind: 'succeeded' | 'failed_unknown_effects' | 'failed_effects' | 'unknown' | 'suppressed' | 'foreign', random: () => number): ExecutionRecord {
  const executionId = id();
  const outcome = kind === 'succeeded' ? 'succeeded' : kind === 'unknown' ? 'unknown' : kind === 'suppressed' ? 'cancelled' : 'failed';
  const snapshot = { executionId, outcome, dispatchState: kind === 'suppressed' ? 'suppressed' : kind === 'unknown' ? 'dispatched' : 'terminal', cancelState: kind === 'suppressed' ? 'acknowledged' : 'none', resultCompleteness: kind === 'unknown' ? 'incomplete' : 'complete', artifactRefs: [] };
  const effects = kind === 'failed_effects' ? { createdCount: 2, deletedCount: 0, createdIds: [id(), id()], deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false } : null;
  const report = kind === 'suppressed' || kind === 'unknown' ? null : { success: outcome === 'succeeded', status: outcome, code: outcome === 'succeeded' ? '' : 'RuntimeFailed', summary: 'x'.repeat(Math.floor(random() * 200)), compilation: { succeeded: true, phase: 'Completed', diagnostics: [] }, effects, target: null, warnings: [] };
  return { submit: { executionId, runId, projectId: scope.projectId, conversationId: kind === 'foreign' ? 'other' : scope.conversationId, target: target(), operationOrCode: { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: id(), version: 1 } }, deadlineUtc: new Date(0).toISOString() }, toolCallId: id(), snapshot, sent: kind !== 'suppressed', cancelRequested: false, ...(kind === 'unknown' ? {} : { result: { sourceEvidence: kind === 'suppressed' ? 'not_dispatched' : 'router_response', snapshot, report } }) } as unknown as ExecutionRecord;
}

test('3.10 explicit ancestry wins; a legacy ancestor is inferred once and never rewritten', () => {
  const legacyHead = runRecord('做一个住宅平面', 0), legacyNext = runRecord('继续', 1);
  const ancestry = admissionAncestry([legacyHead, legacyNext], 'r3', '继续', legacyNext);
  assert.deepEqual(ancestry, { continuationOfRunId: legacyNext.run.runId, chainId: legacyHead.run.runId, ancestryInferred: true });
  const explicit = runRecord('继续', 2, ancestry, 'r3');
  assert.deepEqual(continuationChain([legacyHead, legacyNext, explicit], explicit).map(r => r.run.runId), [legacyHead.run.runId, legacyNext.run.runId, 'r3']);
  assert.equal(legacyNext.run.chainId, undefined, 'legacy records stay as they were');
  // A new substantive request starts its own chain even directly after a continuation.
  assert.deepEqual(admissionAncestry([explicit], 'r4', '换一个方案：做办公楼', explicit), { chainId: 'r4' });
  const fresh = runRecord('做办公楼', 3, { chainId: 'r4' }, 'r4'), next = runRecord('继续', 4, admissionAncestry([fresh], 'r5', '继续', fresh), 'r5');
  assert.deepEqual(next.run.continuationOfRunId, 'r4'); assert.equal(next.run.chainId, 'r4'); assert.equal(next.run.ancestryInferred, undefined);
  // Explicit ancestry is followed even where the intent heuristic would differ (a continue with extra words).
  const worded = runRecord('继续，把南立面也做了', 5, { continuationOfRunId: 'r5', chainId: 'r4' });
  assert.deepEqual(continuationChain([legacyHead, legacyNext, explicit, fresh, next, worded], worded).map(r => r.run.runId), ['r4', 'r5', worded.run.runId]);
  // Another conversation is never part of a chain.
  const foreign = { ...runRecord('继续', 6, { continuationOfRunId: 'r5', chainId: 'r4' }), principalId: 'other' } as RunRecord;
  assert.deepEqual(continuationChain([fresh, next, foreign], foreign).map(r => r.run.runId), [foreign.run.runId]);
});

test('property: the projection lists exactly the chain\'s unresolved facts (>128, mixed legacy records) within the budget and round-trips', { timeout: 120_000 }, t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-projection-')); const store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const failures = new WorkflowFailures(store);
  const kinds = ['succeeded', 'failed_unknown_effects', 'failed_effects', 'unknown', 'suppressed', 'foreign'] as const;
  let sawLarge = false, sawDegraded = false;
  for (let seed = 1; seed <= 24; seed++) {
    const random = prng(seed);
    scope.conversationId = 'c' + seed;
    // An unrelated earlier chain, then a chain of 1-4 runs whose first links may be legacy (no chainId).
    const before = runRecord('另一个任务', 0);
    const runs: RunRecord[] = [before];
    const length = 2 + Math.floor(random() * 3), legacyLinks = Math.floor(random() * length);
    for (let i = 0; i < length; i++) {
      const runId = id(), previous = runs.at(-1)!, intent = i === 0 ? '做一个 MIC 住宅平面' : '继续';
      runs.push(runRecord(intent, i + 1, i < legacyLinks ? {} : admissionAncestry(runs, runId, intent, previous), runId));
    }
    const current = runs.at(-1)!;
    const executions: ExecutionRecord[] = [];
    const size = seed % 4 === 0 ? 450 + Math.floor(random() * 300) : Math.floor(random() * 60);
    for (let i = 0; i < size; i++) executions.push(execution(runs[1 + Math.floor(random() * (runs.length - 1))]!.run.runId, kinds[Math.floor(random() * kinds.length)]!, random));
    for (let i = 0; i < 5; i++) executions.push(execution(before.run.runId, 'failed_unknown_effects', random));
    for (const r of runs) store.put('run', r.run.runId, r);
    for (const e of executions) store.put('execution', e.submit.executionId, e);
    const chain = new Set(continuationChain(runs, current).map(r => r.run.runId));
    assert.ok(!chain.has(before.run.runId));
    const blockers = failures.sync(structuredClone(current), false);
    const expected = new Set(blockers.filter(b => b.state !== 'resolved' && b.runId !== current.run.runId && executions.some(e => e.submit.executionId === b.executionId && e.submit.conversationId === scope.conversationId)).map(b => b.executionId));
    const projection = continuationProjection(runs, executions, current, { blockers });
    const identities = projection.facts.map(f => f.executionId);
    assert.equal(new Set(identities).size, identities.length, 'each fact once');
    assert.deepEqual(new Set(identities), expected, 'fact identities equal the chain\'s unresolved set');
    for (const fact of projection.facts) {
      const source = executions.find(e => e.submit.executionId === fact.executionId)!;
      assert.equal(fact.originRunId, source.submit.runId); assert.ok(chain.has(fact.originRunId)); assert.equal(fact.outcome, source.snapshot.outcome); assert.ok(fact.state && fact.code && fact.completeness);
    }
    const serialized = serializeProjection(projection), tokens = estimateTokens(serialized);
    assert.equal(projection.budget.estimatedTokens > 0, true);
    if (projection.budget.exceeded) assert.equal(projection.budget.detailLevel, 4, 'details go before identities');
    else assert.ok(tokens <= PROJECTION_TOKEN_LIMIT + 16, `projection ${tokens} tokens`);
    sawLarge ||= expected.size > 128; sawDegraded ||= projection.budget.detailLevel > 0;
    // Round-trip: the persisted bytes parse back to the same projection and re-serialize identically.
    const parsed = parseJson<typeof projection>(serialized, { maxBytes: 16_777_216 });
    assert.deepEqual(parsed, JSON.parse(JSON.stringify(projection)));
    assert.equal(canonicalJson(parsed), serialized);
    assert.deepEqual(continuationFacts(projection).map(f => f.executionId), identities);
    // Generating again from the same facts gives the same bytes (only the run start ever generates it).
    assert.equal(serializeProjection(continuationProjection(runs, executions, current, { blockers })), serialized);
  }
  assert.ok(sawLarge, 'some chain held more than 128 unresolved facts'); assert.ok(sawDegraded, 'some projection needed the budget');
});

test('6: the estimator bounds identifier-heavy JSON conservatively', () => {
  const ids = JSON.stringify(Array.from({ length: 100 }, () => ({ executionId: id(), originRunId: id() })));
  // A UUID is 36 characters and commonly 20+ tokens; 2.5 characters per token stays above that.
  assert.ok(estimateTokens(ids) >= Math.ceil(ids.length / 2.5)); assert.equal(estimateTokens('上一轮'), 3); assert.equal(estimateTokens('abcde'), 2);
});

test('3.11 a budget too small for details keeps every identity and marks the excess', () => {
  const head = runRecord('做一个住宅平面', 0), current = runRecord('继续', 1, { continuationOfRunId: head.run.runId, chainId: head.run.runId });
  const random = prng(7), executions = Array.from({ length: 400 }, () => execution(head.run.runId, 'failed_effects', random));
  const blockers = executions.map(e => ({ blockerId: e.submit.executionId, runId: head.run.runId, executionId: e.submit.executionId, target: e.submit.target, code: 'RuntimeFailed', state: 'requires_user' as const, message: '执行结果或副作用未确认；不影响后续工作。' }));
  const small = continuationProjection([head, current], executions, current, { blockers, limit: 2000 });
  assert.equal(small.facts.length, 400); assert.equal(small.budget.exceeded, true); assert.equal(small.budget.detailLevel, 4);
  assert.deepEqual(Object.keys(small.facts[0]!).sort(), ['code', 'completeness', 'executionId', 'originRunId', 'outcome', 'state', 'target']);
  // 7: the most compact level keeps the whole target identity, host instance included.
  small.facts.forEach((fact, index) => { const t = executions[index]!.submit.target as Extract<TargetAddress, { kind: 'host_selector' }>; assert.equal(small.targets![fact.target as string], `device:${t.deviceId}/host:${t.hostInstanceId}/Rhino/RhinoDocument/document:${t.documentId}`); });
  // 7: at the compact level every earlier run still names its message index.
  assert.equal(small.priorRuns[0]!.messageIndex, 'aimo_read_history runId=' + head.run.runId + ' cursor=0');
  const full = continuationProjection([head, current], executions.slice(0, 3), current, { blockers: blockers.slice(0, 3) });
  assert.equal(full.budget.detailLevel, 0); assert.deepEqual(full.facts[0]!.effects, { counts: { createdCount: 2, deletedCount: 0, createdIdsTruncated: false, deletedIdsTruncated: false }, ids: { createdIds: (executions[0]!.result!.report!.effects as { createdIds: string[] }).createdIds, deletedIds: [] } });
  assert.equal(full.continuationOfRunId, head.run.runId); assert.equal(full.chainId, head.run.runId);
});
