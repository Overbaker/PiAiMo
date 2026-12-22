// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TaskRecord } from '@aimo/agent-orchestrator';
import { HYBRID_RESULT_MEDIA_TYPE, PROGRAM_MEDIA_TYPE, assertContract } from '@aimo/contracts';
import type { Artifact, ArtifactRef, HybridResult, ParameterProgram } from '@aimo/contracts';
import { ModuleHandoff, createArchitecturalPatch, gridMesh, mergeMeshes, patchFitFromMesh, patchMesh, boxMesh, type Json, type PartLineage, type ShapeAssembly } from '@aimo/hybrid-modeling';
import { HybridModelingBridge, readHybridModelingFlag, type HybridScope, type SubmitRequest } from '../src/hybrid-modeling/bridge.js';
import { delegateInput, StoreHandoff } from '../src/hybrid-modeling/handoff.js';
import { HYBRID_WORKER_TOOL_NAMES, hybridWorkerTools } from '../src/hybrid-modeling/tools.js';
import { prepareProgramDefinition } from '../src/parameter-programs.js';
import type { RunRecord } from '../src/records.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudError } from '../src/store.js';
import { actor, account, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

/** Scratch lives in the repository's ignored tmp/ directory, not a system temp directory. */
function scratch(): string { const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true }); return mkdtempSync(root + '/hybrid-cloud-'); }
async function fixture(t: test.TestContext, options: { maxAssetBytes?: number } = {}) {
  const directory = scratch(), service = serviceAt(directory, new ManagedPiFactory(), true);
  const task = newTask(service), origin = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => service.getRun(actor, origin.runId).run.phase === 'terminal', 'origin run');
  const setPhase = (phase: RunRecord['run']['phase']) => { const r = service.store.get<RunRecord>('run', origin.runId)!; service.store.put('run', origin.runId, { ...r, run: { ...r.run, phase, ...(phase === 'terminal' ? {} : { outcome: null }) } }); };
  setPhase('running');
  const bridge = new HybridModelingBridge(service.store, service.artifacts, { enabled: true, maxConcurrent: 2, maxMemoryMb: 128, ...options });
  t.after(async () => { await bridge.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const scope: HybridScope = { principalId: actor.principalId, projectId: task.project.projectId, runId: origin.runId };
  return { service, bridge, scope, setPhase, projectId: task.project.projectId, runId: origin.runId };
}
const roof = patchMesh(createArchitecturalPatch({ kind: 'roof', span: 20, depth: 12, rise: 3 }, { topologyRevision: 'r', objectiveRevision: 'o', correspondenceRevision: 'c' }), 8);
const request = (over: Partial<SubmitRequest>): SubmitRequest => ({ capability: 'shape.decompose', submissionKey: 'k', schema: 'mesh-decompose/v1', inputRefs: [], payload: {}, representation: 'mesh', unit: 'm',
  topology: 'independent-parts', derivative: 'none', partIds: ['site'], baselineRevision: 'a1', intentRevision: 'i1', interfaceRevision: 'if1', evaluationProfile: 'e1', ...over });
const fakeTask = (scope: HybridScope, taskId = 'task-1') => ({ id: taskId, scope: { principalId: scope.principalId, projectId: scope.projectId, conversationId: 'c', runId: scope.runId } }) as unknown as TaskRecord;
/** Matches a CloudError by its stable code (its message is user-facing text). */
const code = (expected: string) => (error: unknown) => error instanceof CloudError && error.error.code === expected;
const artifactText = (service: AiMoSessionService, ref: ArtifactRef) => readFileSync(service.artifacts.path(ref), 'utf8');
const artifactsOf = (service: AiMoSessionService, projectId: string, mediaType: string) => service.artifacts.list(projectId).filter(a => a.mediaType === mediaType);

test('the hybrid bridge is off by default and ordinary service construction is unchanged', async t => {
  assert.equal(readHybridModelingFlag({}), false); assert.equal(readHybridModelingFlag({ AIMO_HYBRID_MODELING: '1' }), true);
  const { service, scope, bridge } = await fixture(t);
  assert.equal(service.hybrid, undefined, 'no bridge without the flag');
  const off = new HybridModelingBridge(service.store, service.artifacts, { enabled: false });
  assert.throws(() => off.submit(scope, request({})), code('hybrid_modeling_disabled'));
  assert.deepEqual(hybridWorkerTools(off, fakeTask(scope), service.store.get<RunRecord>('run', scope.runId)!), []);
  assert.equal(bridge.enabled, true);
  const enabled = new AiMoSessionService({ dataDirectory: scratch(), initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account], piFactory: new ManagedPiFactory(), hybridModeling: true });
  t.after(async () => { await enabled.close(); rmSync(enabled.store.directory, { recursive: true, force: true }); });
  assert.equal(enabled.hybrid?.enabled, true);
});

test('managed geometry assets: decompose and fit in isolated compute; late cancel cannot publish; no host or visual state changes', async t => {
  const { service, bridge, scope, projectId } = await fixture(t);
  const executions = service.store.all('execution').length, visual = JSON.stringify(service.store.all('visual_review'));
  const { meshRef } = bridge.saveCandidate(scope, 'survey', mergeMeshes([roof, boxMesh([0, 20, 0], [6, 26, 5])]), []);
  const job = bridge.submit(scope, request({ inputRefs: [meshRef], submissionKey: 'decompose-1' }));
  await bridge.settle(job.jobId);
  const done = bridge.status(scope, job.jobId); assert.equal(done.state, 'succeeded', JSON.stringify(done));
  assert.equal(done.outputRefs.length, 2);
  const parts = (done.payload as unknown as { parts: PartLineage[] }).parts; assert.ok(parts.every(p => p.sourceAsset.startsWith(meshRef.artifactId + '@1')));
  assert.deepEqual(service.artifacts.get(done.outputRefs[0]!).parentRefs, [meshRef], 'part lineage is kept as artifact parents');
  assert.deepEqual(bridge.submit(scope, request({ inputRefs: [meshRef], submissionKey: 'decompose-1' })).jobId, job.jobId, 'same key and input is the same job');
  assert.throws(() => bridge.submit(scope, request({ inputRefs: [meshRef], submissionKey: 'decompose-1', partIds: ['other'] })), code('submission_conflict'));
  const fit = patchFitFromMesh(roof, 2, 2, { topologyRevision: 't', objectiveRevision: 'o', correspondenceRevision: 'c' }, { maxIterations: 800 });
  const fitJob = bridge.submit(scope, request({ capability: 'shape.fit.geometry', schema: 'patch-fit/v1', representation: 'bezier-patch', topology: 'open-shell', submissionKey: 'fit-1', inputRefs: [done.outputRefs[0]!], payload: { fit, method: 'analytic-gradient' } as unknown as Json }));
  await bridge.settle(fitJob.jobId);
  const fitted = bridge.status(scope, fitJob.jobId); assert.equal(fitted.state, 'succeeded', JSON.stringify(fitted));
  assert.ok(Number((fitted.payload as { finalLoss: number }).finalLoss) < 1e-4);
  assert.ok(bridge.computeEvents().some(e => e.operation === 'fit-bezier-patch' && e.outcome === 'succeeded'), 'ran in the managed isolated process');
  const before = artifactsOf(service, projectId, 'application/vnd.aimo.mesh+json').length;
  const late = bridge.submit(scope, request({ inputRefs: [meshRef], submissionKey: 'decompose-late' })); bridge.cancel(scope, late.jobId); await bridge.settle(late.jobId);
  assert.equal(bridge.status(scope, late.jobId).state, 'cancelled');
  assert.equal(artifactsOf(service, projectId, 'application/vnd.aimo.mesh+json').length, before, 'cancelled work published nothing');
  assert.equal(service.store.all('execution').length, executions, 'no host execution'); assert.equal(JSON.stringify(service.store.all('visual_review')), visual, 'visual budget untouched');
});

test('scope, cross-project references, revocation, ended runs and large assets are bounded', async t => {
  const { service, bridge, scope, setPhase } = await fixture(t, { maxAssetBytes: 20_000 });
  const other = newTask(service), foreignRun = service.submit(actor, other.conversation.conversationId, other.intent);
  await eventually(() => service.getRun(actor, foreignRun.runId).run.phase === 'terminal', 'foreign');
  const foreign = service.artifacts.createManaged(other.project.projectId, foreignRun.runId, 'foreign.mesh.json', '{}', 'json', 'application/vnd.aimo.mesh+json');
  assert.throws(() => bridge.submit(scope, request({ inputRefs: [foreign] })), code('hybrid_asset_forbidden'));
  assert.throws(() => bridge.status({ ...scope, principalId: 'other' }, 'x'), code('hybrid_scope_forbidden'));
  const { meshRef } = bridge.saveCandidate(scope, 'small', gridMesh(2, 2, (u, v) => [u, v, 0]), []);
  const summary = bridge.read(scope, meshRef, { kind: 'samples', count: 500 }) as { samples: unknown[]; triangles: number };
  assert.equal(summary.samples.length, 128, 'derived views are bounded'); assert.equal(summary.triangles, 8);
  const { meshRef: big } = bridge.saveCandidate(scope, 'big', gridMesh(60, 60, (u, v) => [u, v, 0]), []);
  assert.throws(() => bridge.read(scope, big, { kind: 'summary' }), code('hybrid_asset_too_large'));
  const record = service.store.get<Artifact>('artifact', meshRef.artifactId + ':1')!; service.store.put('artifact', meshRef.artifactId + ':1', { ...record, availability: 'missing' });
  assert.throws(() => bridge.read(scope, meshRef, { kind: 'summary' }), code('hybrid_asset_revoked'));
  setPhase('terminal');
  assert.throws(() => bridge.saveCandidate(scope, 'after', gridMesh(1, 1, (u, v) => [u, v, 0]), []), code('hybrid_run_not_active'));
});

test('worker module tools compute and save binary candidates without host, delegation or completion authority', async t => {
  const { service, bridge, scope } = await fixture(t);
  const tools = hybridWorkerTools(bridge, fakeTask(scope), service.store.get<RunRecord>('run', scope.runId)!);
  assert.deepEqual(tools.map(tool => tool.name), [...HYBRID_WORKER_TOOL_NAMES]);
  for (const forbidden of ['aimo_host_execute', 'aimo_execute', 'aimo_complete', 'aimo_delegate', 'aimo_working_set']) assert.ok(!tools.some(tool => tool.name === forbidden));
  const call = async (name: string, args: unknown) => { const result = await tools.find(tool => tool.name === name)!.execute('call-1', args as never, undefined, undefined as never, undefined as never); return { value: JSON.parse((result.content[0] as { text: string }).text), error: (result.details as { aimoWorkerError?: boolean }).aimoWorkerError === true }; };
  const saved = await call('aimo_hybrid_save_candidate', { name: 'roof candidate', positions: roof.positions, indices: roof.indices });
  assert.equal(saved.error, false); assert.equal(service.artifacts.get(saved.value.previewRef).mediaType, 'model/gltf-binary');
  const submitted = await call('aimo_hybrid_submit', request({ inputRefs: [saved.value.meshRef], submissionKey: 'w1' }));
  await bridge.settle(submitted.value.jobId);
  assert.equal((await call('aimo_hybrid_status', { jobId: submitted.value.jobId })).value.state, 'succeeded');
  const view = await call('aimo_hybrid_read', { artifactRef: saved.value.meshRef, view: 'section', axis: 'x', offset: 10 });
  assert.ok(view.value.section.points.length > 0 && !('positions' in view.value));
  const refused = await call('aimo_hybrid_read', { artifactRef: { artifactId: 'nope', version: 1 }, view: 'summary' });
  assert.equal(refused.error, true);
});

test('frozen module handoff: dependent tasks wait, two ready tasks overlap in real processes, late results are stale', async t => {
  const { service, bridge, scope } = await fixture(t);
  const board = new ModuleHandoff(new StoreHandoff(service.store, scope.runId)), part = (id: string, revision: string) => ({ id, revision, source: a, active: a, topologyRevision: 't', parameters: {}, editable: [], lineage: [] });
  const { meshRef } = bridge.saveCandidate(scope, 'survey', roof, []);
  const a = bridge.assetRef(scope, meshRef);
  let assembly: ShapeAssembly = { revision: 'a1', intentRevision: 'i1', interfaceRevision: 'if1', parts: [part('site', 's1')] };
  const spec = (id: string, parts: string[], deps: string[] = []) => ({ id, capability: 'shape.fit.geometry' as const, purpose: 'fit ' + parts.join(), partIds: parts, inputRefs: [meshRef.artifactId + '@1'], moduleProfile: { moduleId: 'isolated-bezier-fit', version: '1', config: {} }, evaluationProfile: 'e1', budgetKey: 'b-' + id, dependsOn: deps, requiresParts: parts });
  board.freeze(assembly, { ...spec('decompose', ['site']), capability: 'shape.decompose', requiresParts: [] });
  board.freeze(assembly, spec('roof-early', ['roof'], ['decompose']));
  assert.deepEqual(board.ready(assembly).map(x => x.id), ['decompose']);
  board.claim('decompose', 'worker-0', assembly); board.complete('decompose', 'worker-0', 'parts', assembly); board.decide('decompose', true, 'accepted');
  assembly = { ...assembly, revision: 'a2', parts: [part('site', 's1'), part('roof', 'r1'), part('facade', 'f1')] };
  const roofTask = board.freeze(assembly, spec('roof@a2', ['roof'], ['decompose'])), facadeTask = board.freeze(assembly, spec('facade@a2', ['facade'], ['decompose']));
  assert.deepEqual(board.ready(assembly).map(x => x.id).sort(), ['facade@a2', 'roof@a2']);
  for (const task of [roofTask, facadeTask]) { const input = delegateInput(task, [meshRef]); assert.ok(input.instruction.includes(task.hash)); assert.deepEqual(input.skillHints, ['aimo-design']); }
  board.claim('roof@a2', 'worker-1', assembly); board.claim('facade@a2', 'worker-2', assembly);
  assert.throws(() => board.claim('roof@a2', 'parent', assembly), /task_already_claimed/);
  const fit = patchFitFromMesh(roof, 3, 3, { topologyRevision: 't', objectiveRevision: 'o', correspondenceRevision: 'c' }, { maxIterations: 1500, tolerance: 1e-14 });
  const jobs = ['roof', 'facade'].map(p => bridge.submit({ ...scope, taskId: p }, request({ capability: 'shape.fit.geometry', schema: 'patch-fit/v1', representation: 'bezier-patch', topology: 'open-shell', submissionKey: 'fit-' + p, partIds: [p], inputRefs: [meshRef], payload: { fit, method: 'analytic-gradient' } as unknown as Json })));
  await Promise.all(jobs.map(j => bridge.settle(j.jobId)));
  const [x, y] = bridge.computeEvents(); assert.ok(x && y && x.startedAt < y.endedAt && y.startedAt < x.endedAt, 'two module computations were in flight together');
  assert.equal(board.complete('facade@a2', 'worker-2', jobs[1]!.jobId, assembly), 'returned');
  assembly = { ...assembly, revision: 'a3', parts: assembly.parts.map(p => p.id === 'roof' ? part('roof', 'r2') : p) };
  assert.equal(board.complete('roof@a2', 'worker-1', jobs[0]!.jobId, assembly), 'stale');
  assert.equal(new ModuleHandoff(new StoreHandoff(service.store, scope.runId)).get('roof@a2').state, 'stale', 'durable across instances');
});

test('realization binds dependency assets into an ordinary parameter program; manual runs need no model; result cards are validated', async t => {
  const { service, bridge, scope, runId } = await fixture(t);
  const { meshRef, previewRef } = bridge.saveCandidate(scope, 'survey', roof, []);
  const domains = { span: { min: 10, max: 40 }, depth: { min: 6, max: 30 }, rise: { min: 0.5, max: 8 } };
  const realized = bridge.realizeRoof(scope, { title: 'Hybrid roof', values: { span: 20, depth: 12, rise: 3 }, domains, topologyRevision: 'roof-t1', dependencyRefs: [meshRef] });
  const artifact = service.artifacts.get(realized.programRef); assert.equal(artifact.mediaType, PROGRAM_MEDIA_TYPE);
  const program = JSON.parse(artifactText(service, realized.programRef)) as ParameterProgram;
  assert.deepEqual(program.inputBindings, [{ artifactRef: meshRef, slot: { kind: 'code' } }]);
  assert.equal((realized.candidate as { hostExecution: string }).hostExecution, 'not_run');
  const record = service.store.get<RunRecord>('run', runId)!;
  const prepared = prepareProgramDefinition(service.artifacts, record, realized.programRef, { ...program, values: { ...program.values, rise: 4.5 } });
  assert.equal(prepared.call.kind, 'code'); assert.ok(artifactText(service, (prepared.call as { codeArtifactRef: ArtifactRef }).codeArtifactRef).includes('double rise = 4.5d;'));
  assert.throws(() => bridge.realizeRoof(scope, { title: 'x', values: { span: 20, depth: 12, rise: 9 }, domains, topologyRevision: 't', dependencyRefs: [] }), code('hybrid_realization_invalid'));
  const report: HybridResult = { schemaVersion: 'aimo/hybrid-result/v1', title: 'Pavilion', assemblyRevision: 'a2', intentRevision: 'i1', profile: { id: 'p', version: 1, hash: 'sha256:' + '0'.repeat(64), unit: 'm' },
    previews: { reference: meshRef, current: previewRef }, parts: [
      { partId: 'roof', label: '屋盖', required: true, representation: 'differentiable', derivative: 'analytic', residualMesh: false, parameters: [{ name: 'rise', value: 3, unit: 'm', min: 0.5, max: 8, affects: ['roof'] }], unmet: [], metrics: [{ id: 'surface.p95', value: 0.01, threshold: 0.2, unit: 'm', passed: true }] },
      { partId: 'ornament', label: '装饰', required: true, representation: 'mesh', derivative: 'none', residualMesh: true, parameters: [], unmet: ['required_edit_capability_missing'], metrics: [] }],
    metrics: [{ id: 'surface.p95', value: 0.01, threshold: 0.2, unit: 'm', passed: true }], unmet: ['ornament:required_edit_capability_missing'], evaluationPassed: true, fullyParametric: false, status: 'partial',
    convergence: [{ round: 1, score: 0.3 }, { round: 2, score: 0.05 }], candidates: [{ id: 'c1', label: '候选 1', score: 0.05, accepted: true }], stop: { reason: 'budget', usage: { solverIterations: 900 } }, provenance: { sources: [meshRef.artifactId], generator: null, bypass: true } };
  const cardRef = bridge.publishResult(scope, report);
  assert.equal(service.artifacts.get(cardRef).mediaType, HYBRID_RESULT_MEDIA_TYPE);
  assert.throws(() => bridge.publishResult(scope, { ...report, fullyParametric: true, status: 'complete' }), /hybrid_result_invalid: \/fullyParametric/);
  assertContract('ArtifactRef', cardRef);
});
