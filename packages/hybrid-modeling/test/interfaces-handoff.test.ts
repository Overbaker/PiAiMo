// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { MemoryHandoff, ModuleHandoff, acceptShapeCandidates, gridMesh, rebaseCandidate, verifyCombinedInterfaces, type MeshData, type ShapeAssembly, type ShapeCandidate, type ShapePart, type SharedInterface } from '../src/core/index.js';
import { ManagedComputeRunner } from '../src/runtime/index.js';
import { asset, outputDir } from './helpers.js';

const part = (id: string, revision: string, lineage: string[] = []): ShapePart => ({ id, revision, source: asset(id), active: asset(id + '@' + revision), topologyRevision: 't1',
  parameters: { height: { value: 6, min: 3, max: 12, unit: 'm' } }, editable: ['height'], lineage });
const base = (): ShapeAssembly => ({ revision: 'a1', intentRevision: 'i1', interfaceRevision: 'if1', parts: [part('roof', 'r1'), part('facade', 'f1')] });
/** Facade in the xz plane (height h); roof eave meets its top edge at z = eave. */
const facade = (h: number): MeshData => gridMesh(4, 2, (u, v) => [u * 20, 0, v * h]);
const roof = (eave: number): MeshData => gridMesh(4, 3, (u, v) => [u * 20, v * 10, eave + 2 * v]);
const seam: SharedInterface = { id: 'eave', revision: 'if1', parts: ['facade', 'roof'], relation: 'seam', tolerance: 0.05, anchors: [0, 10, 20].map(x => ({ id: 'x' + x, point: [x, 0, 6] as [number, number, number] })) };
const candidate = (id: string, replaces: string, revision: string): ShapeCandidate => ({ id, baselineRevision: 'a1', intentRevision: 'i1', interfaceRevision: 'if1', readSet: { [replaces]: replaces === 'roof' ? 'r1' : 'f1' }, replaces: [replaces], parts: [part(replaces, revision, [replaces])] });
function store(initial: ShapeAssembly) { let current = initial; return { get: () => current, compareAndSwap: (expected: string, next: ShapeAssembly) => { if (current.revision !== expected) return false; current = next; return true; }, current: () => current }; }

test('two locally valid parts with a seam gap are not accepted; the corrected pair publishes new combined evidence', async () => {
  const s = store(base()), geometry = (roofEave: number) => ({ facade: facade(6), roof: roof(roofEave) });
  let evidence = verifyCombinedInterfaces('a2', 'if1', [seam], geometry(6.4));
  await assert.rejects(acceptShapeCandidates(s, [candidate('roof-fit', 'roof', 'r2'), candidate('facade-program', 'facade', 'f2')], 'a2', 'combined-1',
    async combined => ({ assemblyRevision: combined.revision, profile: 'combined-1', passed: (evidence = verifyCombinedInterfaces(combined.revision, combined.interfaceRevision, [seam], geometry(6.4))).passed, diagnostics: [] })), /assembly_verification_failed/);
  assert.equal(s.current().revision, 'a1', 'baseline unchanged');
  assert.deepEqual(evidence.diagnostics.map(d => d.code === 'seam_gap' && [d.parts, d.revision]), Array(3).fill([['facade', 'roof'], 'if1']));
  const accepted = await acceptShapeCandidates(s, [candidate('roof-fit-2', 'roof', 'r3'), candidate('facade-program', 'facade', 'f2')], 'a2', 'combined-1',
    async combined => { const e = verifyCombinedInterfaces(combined.revision, combined.interfaceRevision, [seam], geometry(6)); assert.notEqual(e.hash, evidence.hash); return { assemblyRevision: combined.revision, profile: 'combined-1', passed: e.passed, diagnostics: [] }; });
  assert.deepEqual(accepted.parts.map(p => p.revision).sort(), ['f2', 'r3']);
  const collision = verifyCombinedInterfaces('a3', 'if1', [seam], { facade: facade(6), roof: gridMesh(2, 2, (u, v) => [u * 20, -5 + v * 10, 2 + v * 6]) });
  assert.ok(collision.diagnostics.some(d => d.code === 'collision'));
});

test('a boundary changed during fitting makes the result stale until an explicit rebase is re-verified', async () => {
  const s = store({ ...base(), revision: 'a2', interfaceRevision: 'if2' }), old = candidate('roof-fit', 'roof', 'r2');
  await assert.rejects(acceptShapeCandidates(s, [old], 'a3', 'p', async c => ({ assemblyRevision: c.revision, profile: 'p', passed: true, diagnostics: [] })), /stale_candidate/);
  const rebased = rebaseCandidate(old, s.current(), { roof: 'r1' });
  assert.notEqual(rebased.id, old.id); assert.equal(rebased.interfaceRevision, 'if2');
  let verified = false;
  await acceptShapeCandidates(s, [rebased], 'a3', 'p', async c => { verified = true; return { assemblyRevision: c.revision, profile: 'p', passed: true, diagnostics: [] }; });
  assert.ok(verified);
});

test('handoff: dependent tasks wait for decomposition, workers overlap for real, the parent cannot duplicate, late results go stale', async t => {
  const board = new ModuleHandoff(new MemoryHandoff());
  let assembly: ShapeAssembly = { revision: 'a1', intentRevision: 'i1', interfaceRevision: 'if1', parts: [part('site', 's1')] };
  const profile = { moduleId: 'm', version: '1', config: {} }, spec = (id: string, partIds: string[], dependsOn: string[], requiresParts: string[]) =>
    ({ id, capability: 'shape.fit.geometry' as const, purpose: id, partIds, inputRefs: ['asset:site@1'], moduleProfile: profile, evaluationProfile: 'e1', budgetKey: 'budget:' + id, dependsOn, requiresParts });
  board.freeze(assembly, { ...spec('decompose', ['site'], [], []), capability: 'shape.decompose' });
  board.freeze(assembly, spec('fit-roof', ['roof'], ['decompose'], ['roof']));
  board.freeze(assembly, spec('program-facade', ['facade'], ['decompose'], ['facade']));
  assert.deepEqual(board.ready(assembly).map(x => x.id), ['decompose']);
  assert.throws(() => board.claim('fit-roof', 'worker-1', assembly), /task_not_ready/);
  board.claim('decompose', 'worker-0', assembly); board.complete('decompose', 'worker-0', 'cand-parts', assembly); board.decide('decompose', true, 'parts accepted');
  assembly = { ...assembly, revision: 'a2', parts: [part('site', 's1'), part('roof', 'r1'), part('facade', 'f1')] };
  // Dependents were frozen before the parts existed: they are re-frozen against the accepted assembly as new identities.
  assert.throws(() => board.freeze(assembly, spec('fit-roof', ['roof'], ['decompose'], ['roof'])), /task_identity_conflict/);
  board.freeze(assembly, spec('fit-roof@a2', ['roof'], ['decompose'], ['roof'])); board.freeze(assembly, spec('program-facade@a2', ['facade'], ['decompose'], ['facade']));
  assert.deepEqual(board.ready(assembly).map(x => x.id).sort(), ['fit-roof@a2', 'program-facade@a2']);
  const a = board.claim('fit-roof@a2', 'worker-1', assembly), b = board.claim('program-facade@a2', 'worker-2', assembly);
  assert.throws(() => board.claim('fit-roof@a2', 'parent', assembly), /task_already_claimed/, 'the parent does not redo delegated work');
  const workRoot = outputDir('handoff'), runner = new ManagedComputeRunner({ workRoot, maxConcurrent: 2, maxMemoryMb: 96, allowTestOperations: true });
  t.after(() => { runner.close(); rmSync(workRoot, { recursive: true, force: true }); });
  await Promise.all([a, b].map(() => runner.execute('selftest.spin', { ms: 300 }, new AbortController().signal)));
  const [x, y] = runner.events; assert.ok(x.startedAt < y.endedAt && y.startedAt < x.endedAt, 'both module tasks were in flight together');
  assert.equal(board.complete('program-facade@a2', 'worker-2', 'cand-facade', assembly), 'returned');
  assembly = { ...assembly, revision: 'a3', parts: assembly.parts.map(p => p.id === 'roof' ? part('roof', 'r2') : p) };
  assert.equal(board.complete('fit-roof@a2', 'worker-1', 'cand-roof-late', assembly), 'stale', 'slow result against an edited roof cannot overwrite it');
  assert.equal(board.get('fit-roof@a2').note, 'baseline a2 superseded by a3');
});
