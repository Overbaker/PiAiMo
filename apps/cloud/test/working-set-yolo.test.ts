// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * aimo-run-latency-economy tasks 4.3–4.6: proposal-time Rhino output completion (D10), the confirmation text (D11),
 * YOLO acceptance of working-set changes (D14) and ask/yolo equivalence of execution checks. Property tests use a seeded
 * Park–Miller generator (`random`), so a failure reproduces from the seed in its message. Device ownership and
 * observations are stubbed at the service boundary (`auth.useDevice`, `devices.list/observed`); everything else is the
 * real session service with a scripted model in place of Pi.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { canonicalJson } from '@aimo/contracts';
import type { ConversationWorkingSet, DiscoveredTarget, OperationOrCode, TargetAddress, TargetList, WorkingSetEntry, WorkingSetProposalRequest } from '@aimo/contracts';
import { bindRhinoOutput, completeRhinoOutput, requireWorkingTarget, targetIdentity } from '../src/working-set.js';
import type { PiCallbacks } from '../src/pi.js';
import type { AiMoSessionService } from '../src/sessions.js';
import { fail, id, now } from '../src/store.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { random, type Rng } from './worker-property-fixture.js';

const selector = (deviceId: string, hostInstanceId: string, targetKind: 'Rhino' | 'Grasshopper', documentId: string, componentId?: string): TargetAddress =>
  componentId ? { kind: 'host_selector', deviceId, hostInstanceId, targetKind: 'Grasshopper', scope: 'GhComponent', documentId, componentId } as TargetAddress
    : { kind: 'host_selector', deviceId, hostInstanceId, targetKind, scope: targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument', documentId } as TargetAddress;
const discovered = (target: TargetAddress, displayName: string, ready = true): DiscoveredTarget => ({ target, observation: { state: 'available', observedAt: now() }, availability: ready ? 'Ready' : 'Unknown', displayName });
const meta = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
const docId = (target: TargetAddress | undefined) => { const m = target && meta(target); return m && 'documentId' in m ? m.documentId : undefined; };
const boundRhino = (target: TargetAddress) => (meta(target) as { rhinoDocumentId?: string } | null)?.rhinoDocumentId;
const code: OperationOrCode = { kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: 'code', version: 1 } } as OperationOrCode;
const entry = (target: TargetAddress, role: WorkingSetEntry['role'], extra: Partial<WorkingSetEntry> = {}): WorkingSetEntry => ({ entryId: id(), target, role, label: 'entry', provenance: 'user', ...extra });
const counter = () => { let n = 0; return () => 'new-' + ++n; };

// ---------------------------------------------------------------------------------------------------------------
// 4.4 — completion is idempotent, adds no duplicates, stays on its device and host, binds exactly what it shows,
// and leaves zero/several relationships, explicit outputs and stale/offline observations unchanged.
// ---------------------------------------------------------------------------------------------------------------
function graph(rng: Rng) {
  const devices = ['dev-1', 'dev-2'], hosts = [randomUUID(), randomUUID()];
  const rhinoDocs = [randomUUID(), randomUUID(), randomUUID()], ghDocs = [randomUUID(), randomUUID(), randomUUID()];
  const online = devices.filter(() => rng.chance(0.8));
  const lists: TargetList[] = online.map(deviceId => {
    const targets: DiscoveredTarget[] = [];
    for (const host of hosts) {
      // The same document ids appear on both devices and both hosts: identity is device + host + document.
      for (const doc of rhinoDocs) if (rng.chance(0.75)) targets.push(discovered(selector(deviceId, host, 'Rhino', doc), 'Rhino ' + doc.slice(0, 4), rng.chance(0.8)));
      for (const doc of ghDocs) if (rng.chance(0.75)) targets.push(discovered(selector(deviceId, host, 'Grasshopper', doc), 'GH ' + doc.slice(0, 4)));
    }
    const relationships = hosts.flatMap(host => ghDocs.flatMap(gh => rng.shuffle(rhinoDocs).slice(0, rng.pick([0, 1, 1, 1, 2]))
      .flatMap(rhino => Array.from({ length: rng.pick([1, 1, 2]) }, () => ({ hostInstanceId: host, ghDocumentId: gh, rhinoDocumentId: rhino, source: rng.pick(['native', 'runtime'] as const), observedAt: now() })))));
    return { deviceId, observedAt: now(), completeness: 'complete' as const, targets, relationships };
  });
  const entries: WorkingSetEntry[] = []; const seen = new Set<string>();
  const add = (value: WorkingSetEntry) => { const key = targetIdentity(value.target!); if (!seen.has(key)) { seen.add(key); entries.push(value); } };
  for (let i = rng.int(6); i >= 0; i--) {
    const deviceId = rng.pick(devices), host = rng.pick(hosts);
    if (rng.chance(0.55)) {
      const target = selector(deviceId, host, 'Grasshopper', rng.pick(ghDocs), rng.chance(0.2) ? randomUUID() : undefined);
      const explicit = rng.chance(0.2) ? { outputTarget: selector(deviceId, host, 'Rhino', rng.pick(rhinoDocs)) } : {};
      add(entry(target, rng.pick(['edit', 'edit', 'edit', 'read', 'reference'] as const), explicit));
    } else add(entry(selector(deviceId, host, 'Rhino', rng.pick(rhinoDocs)), rng.pick(['edit', 'output', 'read', 'reference'] as const)));
  }
  if (rng.chance(0.3)) entries.push({ entryId: id(), artifactRef: { artifactId: id(), version: 1 }, role: 'reference', label: 'image', provenance: 'user' });
  return { lists, entries };
}
const uniqueRhino = (lists: readonly TargetList[], target: TargetAddress) => {
  const m = meta(target)!, list = lists.find(value => value.deviceId === target.deviceId);
  return [...new Set((list?.relationships ?? []).filter(r => r.hostInstanceId === m.hostInstanceId && r.ghDocumentId === docId(target)).map(r => r.rhinoDocumentId))];
};

test('PBT completion: idempotent, duplicate-free, same device and host, binds what it shows, unchanged when ambiguous', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const rng = random(seed), { lists, entries } = graph(rng);
    const change = { expectedRevision: 3, routingMode: 'auto' as const, entries, reason: 'r' };
    const before = structuredClone(change), newId = counter();
    const once = completeRhinoOutput(change, lists, newId);
    assert.deepEqual(change, before, `seed ${seed}: the input change is not mutated`);
    assert.deepEqual(completeRhinoOutput(once, lists, newId), once, `seed ${seed}: idempotent`);
    const identities = once.entries.map(value => value.target ? targetIdentity(value.target) : canonicalJson(value.artifactRef));
    assert.equal(new Set(identities).size, identities.length, `seed ${seed}: one effective role per resource`);
    assert.equal(new Set(once.entries.map(value => value.entryId)).size, once.entries.length, `seed ${seed}: unique entry ids`);
    const completedOutputs = new Set<string>();
    for (const original of entries) {
      const result = once.entries.find(value => value.entryId === original.entryId)!;
      const m = original.target && meta(original.target);
      const candidate = original.role === 'edit' && !original.outputTarget && m?.targetKind === 'Grasshopper';
      if (!candidate || !result.outputTarget) continue;
      completedOutputs.add(targetIdentity(result.outputTarget));
      const rhinoIds = uniqueRhino(lists, original.target!);
      assert.equal(rhinoIds.length, 1, `seed ${seed}: completed only with exactly one related Rhino document`);
      const output = meta(result.outputTarget)!;
      assert.equal(result.outputTarget.deviceId, original.target!.deviceId, `seed ${seed}: same device`);
      assert.equal(output.hostInstanceId, m!.hostInstanceId, `seed ${seed}: same host instance`);
      assert.equal(docId(result.outputTarget), rhinoIds[0]);
      const observed = lists.find(value => value.deviceId === original.target!.deviceId)!.targets.find(value => targetIdentity(value.target) === targetIdentity(result.outputTarget!));
      assert.equal(observed?.availability, 'Ready', `seed ${seed}: only a Ready, currently observed document`);
      const bound = once.entries.find(value => value.target && targetIdentity(value.target) === targetIdentity(result.outputTarget!));
      assert.ok(bound && ['edit', 'output'].includes(bound.role), `seed ${seed}: the shown output is writable in the scope`);
      // What is shown is exactly what execution binds for a baking GH call.
      const set: ConversationWorkingSet = { conversationId: 'c', revision: 4, routingMode: 'auto', entries: once.entries, updatedAt: now() };
      const discovery = { targets: lists.find(value => value.deviceId === original.target!.deviceId)!, capabilities: {} } as never;
      assert.equal(boundRhino(bindRhinoOutput(set, original.target!, code, discovery)), docId(result.outputTarget), `seed ${seed}: approved output = shown output`);
    }
    for (const original of entries) {
      const result = once.entries.find(value => value.entryId === original.entryId)!;
      if (result.outputTarget && !original.outputTarget) continue;
      if (original.target && completedOutputs.has(targetIdentity(original.target))) {
        // Only a read/reference role is promoted, to output; edit/output stay.
        assert.equal(result.role, ['read', 'reference'].includes(original.role) ? 'output' : original.role, `seed ${seed}`);
        assert.deepEqual({ ...result, role: original.role }, original, `seed ${seed}`);
      } else assert.deepEqual(result, original, `seed ${seed}: entries without a single relationship, or with an explicit output, are unchanged`);
    }
    for (const added of once.entries.slice(entries.length)) {
      assert.equal(added.role, 'output'); assert.ok(completedOutputs.has(targetIdentity(added.target!)), `seed ${seed}: only completion outputs are added`);
    }
  }
});

test('completion leaves offline devices, stale observations and cross-device twins alone', () => {
  const host = randomUUID(), gh = randomUUID(), rhino = randomUUID();
  const ghTarget = selector('dev-1', host, 'Grasshopper', gh);
  const relation = { hostInstanceId: host, ghDocumentId: gh, rhinoDocumentId: rhino, source: 'native' as const, observedAt: now() };
  const change = { expectedRevision: 0, routingMode: 'auto' as const, entries: [entry(ghTarget, 'edit')], reason: 'r' };
  // Offline: dev-1 is not among the observed lists; the twin on dev-2 has the same document ids.
  const twin: TargetList = { deviceId: 'dev-2', observedAt: now(), completeness: 'complete', targets: [discovered(selector('dev-2', host, 'Rhino', rhino), 'Twin')], relationships: [relation] };
  assert.deepEqual(completeRhinoOutput(change, [twin]), change);
  // Stale: the relationship is observed, the Rhino document is not (or is not Ready).
  for (const targets of [[], [discovered(selector('dev-1', host, 'Rhino', rhino), 'Wall', false)]])
    assert.deepEqual(completeRhinoOutput(change, [{ deviceId: 'dev-1', observedAt: now(), completeness: 'partial', targets, relationships: [relation] }]), change);
});

// ---------------------------------------------------------------------------------------------------------------
// Service fixture: one owned online device with two host documents and a foreign device the person does not own.
// ---------------------------------------------------------------------------------------------------------------
const DEV = 'dev-owned', FOREIGN = 'dev-foreign';
interface World { host: string; rhino: TargetAddress[]; names: string[]; ghSingle: TargetAddress; ghAmbiguous: TargetAddress; list: TargetList }
function world(): World {
  const host = randomUUID(), docs = [randomUUID(), randomUUID(), randomUUID()], names = ['Wall', 'Roof', 'Site'];
  const rhino = docs.map(doc => selector(DEV, host, 'Rhino', doc));
  const ghSingle = selector(DEV, host, 'Grasshopper', randomUUID()), ghAmbiguous = selector(DEV, host, 'Grasshopper', randomUUID());
  const list: TargetList = { deviceId: DEV, observedAt: now(), completeness: 'complete', targets: [...rhino.map((target, i) => discovered(target, names[i]!)), discovered(ghSingle, 'Facade GH'), discovered(ghAmbiguous, 'Mass GH')],
    relationships: [{ hostInstanceId: host, ghDocumentId: docId(ghSingle)!, rhinoDocumentId: docs[0]!, source: 'native', observedAt: now() },
      { hostInstanceId: host, ghDocumentId: docId(ghAmbiguous)!, rhinoDocumentId: docs[1]!, source: 'native', observedAt: now() }, { hostInstanceId: host, ghDocumentId: docId(ghAmbiguous)!, rhinoDocumentId: docs[2]!, source: 'runtime', observedAt: now() }] };
  return { host, rhino, names, ghSingle, ghAmbiguous, list };
}
function stubDevices(service: AiMoSessionService, w: World): void {
  const devices = service.devices as unknown as Record<string, unknown>, auth = service.auth as unknown as Record<string, unknown>;
  devices.list = () => [{ deviceId: DEV, displayName: 'Workstation', connectionState: 'online', connectionEpoch: 'epoch-1' }];
  devices.observed = (deviceId: string) => ({ targets: deviceId === DEV ? w.list : { deviceId, observedAt: null, completeness: 'unknown', targets: [] }, capabilities: { deviceId, catalogHash: 'x', observedAt: now(), completeness: 'unknown', routerStatus: 'Unknown', hostStatus: 'NotAdvertised', operations: [] } });
  auth.useDevice = (_principal: string, deviceId: string) => deviceId === DEV ? { deviceId, connectionState: 'online' } : fail(403, 'device_forbidden', 'auth', 'The device is not authorized for this project.');
}
const errorCode = (error: unknown) => (error as { error?: { code?: string } }).error?.code ?? (error instanceof Error ? error.message : String(error));
const accepted = (service: AiMoSessionService) => service.store.all<{ status: string }>('working_set_proposal').filter(value => value.status === 'accepted').length;
const yoloAudits = (service: AiMoSessionService) => service.store.all<{ basis?: string }>('working_set_instruction').filter(value => value.basis === 'yolo');

async function runScript(approvalMode: 'ask' | 'yolo' | undefined, intent: string, w: World, script: (callbacks: PiCallbacks, service: AiMoSessionService, conversationId: string, runId: string) => Promise<void>, answer?: (service: AiMoSessionService, runId: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-yolo-scope-')); let service!: AiMoSessionService; let failure: unknown;
  const factory = new ManagedPiFactory(async (_manager, callbacks, context) => {
    try { await script(callbacks, service, context.conversationId, context.runId); } catch (error) { failure = error; }
    await callbacks.complete('Done.', []);
  });
  service = serviceAt(directory, factory, true); stubDevices(service, w);
  try {
    const task = newTask(service);
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent, ...(approvalMode ? { approvalMode } : {}) });
    await eventually(() => { const run = service.getRun(actor, receipt.runId).run; if (run.phase === 'waiting_input' && answer) answer(service, receipt.runId); return run.phase === 'terminal'; }, 'Scripted run did not finish', 20_000);
    if (failure) throw failure;
    return { service, runId: receipt.runId, conversationId: task.conversation.conversationId, close: async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); } };
  } catch (error) { await service.close(); rmSync(directory, { recursive: true, force: true }); throw error; }
}
const acceptScope = (service: AiMoSessionService, runId: string) => {
  const input = service.getRun(actor, runId).run.inputRequest!;
  if (input.status === 'open') service.answer(actor, runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'working_set', kind: 'choice', optionId: 'accept' }] });
};

// ---------------------------------------------------------------------------------------------------------------
// 4.3 / D10 scenarios in an ask run: the question names the bound output or says it is unspecified.
// ---------------------------------------------------------------------------------------------------------------
test('ask: a GH edit proposal includes its single associated Rhino output and names it; an ambiguous one says unspecified', async () => {
  const w = world(); const prompts: string[] = [];
  const fixture = await runScript('ask', 'Edit the facade graph.', w, async (callbacks, service, conversationId) => {
    const set = service.getWorkingSet(actor, conversationId);
    await callbacks.workingSet!({ expectedRevision: set.revision, routingMode: 'auto', entries: [entry(w.ghSingle, 'edit'), entry(w.ghAmbiguous, 'edit')], reason: 'Edit both graphs.' }, undefined, 'scope-1');
  }, (service, runId) => { prompts.push(service.getRun(actor, runId).run.inputRequest!.questions[0]!.prompt); acceptScope(service, runId); });
  try {
    const prompt = prompts[0]!;
    assert.match(prompt, new RegExp(`Facade GH .* → Rhino 输出：Wall / ${docId(w.rhino[0])!.slice(0, 8)}（可写入/Bake）`));
    assert.match(prompt, /Mass GH .* → Rhino 输出：未指定（执行 Bake 前需确认）/);
    assert.doesNotMatch(prompt, /按已确认关联/);
    const set = fixture.service.getWorkingSet(actor, fixture.conversationId);
    const wall = set.entries.find(value => targetIdentity(value.target!) === targetIdentity(w.rhino[0]!));
    assert.equal(wall?.role, 'output');
    // A later baking GH execution is not refused with rhino_output_required.
    assert.equal(boundRhino(bindRhinoOutput(set, w.ghSingle, code, { targets: w.list } as never)), docId(w.rhino[0]));
    assert.throws(() => bindRhinoOutput(set, w.ghAmbiguous, code, { targets: w.list } as never), /Bake permission/);
  } finally { await fixture.close(); }
});

// ---------------------------------------------------------------------------------------------------------------
// 4.5 — YOLO: each valid non-no-op change → one accepted proposal, one revision, one audit, no question; replays
// apply once; invalid, stale, concurrent and crashed changes grant nothing.
// ---------------------------------------------------------------------------------------------------------------
type Op = 'add' | 'gh' | 'foreign' | 'unobserved' | 'stale' | 'noop' | 'concurrent' | 'replay' | 'crash' | 'named';
test('PBT YOLO acceptance: one proposal, revision and audit per valid change; nothing for invalid ones; never a question', { timeout: 120_000 }, async () => {
  for (let seed = 1; seed <= 16; seed++) {
    const rng = random(seed * 7919), w = world(), named = rng.chance(0.4);
    const ops: Op[] = Array.from({ length: 4 + rng.int(5) }, () => rng.pick(['add', 'add', 'gh', 'foreign', 'unobserved', 'stale', 'noop', 'concurrent', 'replay', 'crash'] as const));
    if (named) ops.unshift('named');
    const records: Array<{ op: Op; code?: string; before: { revision: number; accepted: number; audits: number; proposals: number }; after: { revision: number; accepted: number; audits: number; proposals: number } }> = [];
    let last: { change: WorkingSetProposalRequest; toolId: string } | undefined;
    const fixture = await runScript('yolo', named ? '修改 "Roof"' : 'Adjust the scope as needed.', w, async (callbacks, service, conversationId) => {
      const snapshot = () => ({ revision: service.getWorkingSet(actor, conversationId).revision, accepted: accepted(service), audits: yoloAudits(service).length, proposals: service.store.all('working_set_proposal').length });
      for (const [index, op] of ops.entries()) {
        let current = service.getWorkingSet(actor, conversationId);
        const without = (target: TargetAddress) => current.entries.filter(value => !value.target || targetIdentity(value.target) !== targetIdentity(target));
        let change: WorkingSetProposalRequest, toolId = `call-${index}`;
        const target = rng.pick(w.rhino);
        switch (op) {
          case 'named': change = { expectedRevision: current.revision, routingMode: 'auto', entries: [...current.entries, entry(w.rhino[1]!, 'edit')], reason: 'named' }; break;
          case 'gh': change = { expectedRevision: current.revision, routingMode: 'auto', entries: [...without(w.ghSingle), entry(w.ghSingle, rng.pick(['edit', 'read'] as const))], reason: 'gh' }; break;
          case 'foreign': change = { expectedRevision: current.revision, routingMode: 'auto', entries: [...current.entries, entry(selector(FOREIGN, w.host, 'Rhino', randomUUID()), 'edit')], reason: 'foreign' }; break;
          case 'unobserved': change = { expectedRevision: current.revision, routingMode: 'auto', entries: [...current.entries, entry(selector(DEV, w.host, 'Rhino', randomUUID()), 'edit')], reason: 'unobserved' }; break;
          case 'stale': change = { expectedRevision: current.revision + rng.pick([-1, 1, 2]), routingMode: current.routingMode === 'auto' ? 'fixed' : 'auto', entries: current.entries, reason: 'stale' }; break;
          case 'noop': change = { expectedRevision: current.revision, routingMode: current.routingMode, entries: current.entries.map(value => ({ ...value, entryId: id(), label: 'relabelled' })), reason: 'noop' }; break;
          case 'replay': if (last) { ({ change, toolId } = last); break; } // falls through to a plain add without a prior call
          default: {
            const existing = current.entries.find(value => value.target && targetIdentity(value.target) === targetIdentity(target));
            change = { expectedRevision: current.revision, routingMode: 'auto', entries: [...without(target), entry(target, existing?.role === 'edit' ? 'read' : 'edit')], reason: op };
          }
        }
        if (op === 'concurrent') {
          // The person changes the scope between the model's read and its call.
          service.updateWorkingSet(actor, conversationId, { expectedRevision: current.revision, routingMode: current.routingMode === 'auto' ? 'fixed' : 'auto', entries: current.entries });
          current = service.getWorkingSet(actor, conversationId);
        }
        const store = service.store as unknown as { put: (bucket: string, key: string, value: unknown) => void };
        const put = store.put.bind(service.store);
        if (op === 'crash') store.put = (bucket, key, value) => { if (bucket === 'working_set_instruction') throw new Error('injected crash'); put(bucket, key, value); };
        const before = snapshot(); let code: string | undefined;
        try { await callbacks.workingSet!(change, undefined, toolId); if (!['replay', 'noop', 'stale', 'foreign', 'unobserved', 'concurrent', 'crash'].includes(op)) last = { change, toolId }; }
        catch (error) { code = errorCode(error); }
        finally { store.put = put; }
        records.push({ op: op === 'replay' && toolId === `call-${index}` ? 'add' : op, ...(code ? { code } : {}), before, after: snapshot() });
      }
    });
    try {
      const run = fixture.service.getRun(actor, fixture.runId);
      assert.equal(run.run.inputRequest, undefined, `seed ${seed}: a YOLO run never asks about scope`);
      assert.equal(fixture.service.store.all('input_answer').length, 0);
      for (const [index, record] of records.entries()) {
        const delta = { revision: record.after.revision - record.before.revision, accepted: record.after.accepted - record.before.accepted, audits: record.after.audits - record.before.audits, proposals: record.after.proposals - record.before.proposals };
        const where = `seed ${seed} op ${index} ${record.op} ${record.code ?? ''}`;
        if (record.op === 'add' || record.op === 'gh') { assert.equal(record.code, undefined, where); assert.deepEqual(delta, { revision: 1, accepted: 1, audits: 1, proposals: 1 }, where); }
        else if (record.op === 'named') { assert.equal(record.code, undefined, where); assert.deepEqual(delta, { revision: 1, accepted: 0, audits: 0, proposals: 0 }, where + ': a named instruction keeps its own basis'); }
        else if (record.op === 'replay' || record.op === 'noop') { assert.equal(record.code, undefined, where); assert.deepEqual(delta, { revision: 0, accepted: 0, audits: 0, proposals: 0 }, where); }
        else { assert.ok(record.code, where + ' must fail'); assert.deepEqual(delta, { revision: 0, accepted: 0, audits: 0, proposals: 0 }, where + ': an invalid change grants nothing'); }
      }
      for (const audit of yoloAudits(fixture.service) as Array<{ runId: string; toolCallId: string; proposalId: string; revision: number; revisionBefore: number }>) {
        assert.equal(audit.runId, fixture.runId); assert.ok(audit.toolCallId); assert.equal(audit.revision, audit.revisionBefore + 1);
        assert.equal(fixture.service.store.require<{ status: string; source: string }>('working_set_proposal', audit.proposalId).status, 'accepted');
      }
      if (named) assert.ok(fixture.service.store.all<{ basis?: string; intent: string }>('working_set_instruction').some(value => value.basis === undefined && value.intent === '修改 "Roof"'), `seed ${seed}: named basis kept`);
    } finally { await fixture.close(); }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 4.6 — ask and yolo reach the same accepted scope and the same execution-time checks, item by item.
// ---------------------------------------------------------------------------------------------------------------
const normalized = (set: ConversationWorkingSet) => set.entries.map(value => canonicalJson({ resource: value.target ? targetIdentity(value.target) : value.artifactRef, role: value.role, output: value.outputTarget ? targetIdentity(value.outputTarget) : null })).sort();
function checks(set: ConversationWorkingSet, w: World): string[] {
  const handle = (target: TargetAddress, rhinoDocumentId: string): TargetAddress => ({ kind: 'host_handle', deviceId: target.deviceId, opaqueHandle: 'h-' + docId(target), metadata: { ...(meta(target) as object), rhinoDocumentId } } as TargetAddress);
  const calls: OperationOrCode[] = [code, { kind: 'operation', name: 'gh_get_canvas_state', version: '1.0.0', parameters: {} }, { kind: 'operation', name: 'gh_capture_preview', version: '1.0.0', parameters: {} }, { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} }];
  const targets = [...w.rhino, w.ghSingle, w.ghAmbiguous, handle(w.ghSingle, randomUUIDFrom(w)), selector(DEV, w.host, 'Rhino', '00000000-0000-4000-8000-000000000000')];
  const out: string[] = [];
  for (const target of targets) for (const call of calls) {
    const outcome = (work: () => unknown) => { try { const value = work(); return 'ok:' + (value ? boundRhino(value as TargetAddress) ?? '' : ''); } catch (error) { return 'error:' + errorCode(error); } };
    out.push(outcome(() => { requireWorkingTarget(set, target, call); }) + '|' + (meta(target)?.targetKind === 'Grasshopper' ? outcome(() => bindRhinoOutput(set, target, call, { targets: w.list } as never)) : '-'));
  }
  return out;
}
const randomUUIDFrom = (w: World) => docId(w.rhino[2])!; // a stale handle bound to another Rhino document

test('PBT boundary equivalence: the same accepted scope yields identical execution checks in ask and yolo', { timeout: 120_000 }, async () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 8; seed++) {
    const rng = random(seed * 104729), w = world();
    const plan = Array.from({ length: 1 + rng.int(3) }, () => rng.shuffle([...w.rhino.map(target => [target, rng.pick(['edit', 'read', 'reference', 'output'] as const)] as const), [w.ghSingle, rng.pick(['edit', 'read'] as const)] as const, [w.ghAmbiguous, rng.pick(['edit', 'read'] as const)] as const]).slice(0, 1 + rng.int(4)));
    const outcomes: Record<string, { sets: string[][]; checks: string[][] }> = {};
    for (const mode of ['ask', 'yolo'] as const) {
      const sets: string[][] = [], results: string[][] = [];
      const fixture = await runScript(mode, 'Adjust scope.', w, async (callbacks, service, conversationId) => {
        for (const step of plan) {
          const current = service.getWorkingSet(actor, conversationId);
          await callbacks.workingSet!({ expectedRevision: current.revision, routingMode: 'auto', entries: step.map(([target, role]) => entry(target, role)), reason: 'step' }, undefined, 'call-' + sets.length);
          const set = service.getWorkingSet(actor, conversationId); sets.push(normalized(set)); results.push(checks(set, w));
        }
      }, acceptScope);
      outcomes[mode] = { sets, checks: results }; await fixture.close();
    }
    assert.deepEqual(outcomes.yolo!.sets, outcomes.ask!.sets, `seed ${seed}: same accepted scope`);
    assert.deepEqual(outcomes.yolo!.checks, outcomes.ask!.checks, `seed ${seed}: same execution checks, item by item`);
    for (const value of outcomes.ask!.checks.flat()) for (const code of value.match(/error:[a-z_]+/g) ?? []) seen.add(code);
  }
  // The generated scopes exercise the refusals the equivalence is about.
  for (const code of ['error:rhino_output_required', 'error:target_reference_stale', 'error:working_set_target_required']) assert.ok(seen.has(code), code + ' ' + [...seen].join(','));
});
