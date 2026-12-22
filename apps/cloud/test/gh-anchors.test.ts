// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { routeRegistry } from '@aimo/contracts';
import type { Artifact, ExecutionResult, GhAnchorRecord, TargetAddress } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash, CloudError, durableWrite, id, now } from '../src/store.js';
import type { ExecutionRecord } from '../src/records.js';
import { GhAnchors, nextAnchorRecord, rebindParameters, resolveParameters, type GhAnchorHostWrite } from '../src/design-workflows/gh-anchors.js';
import { isDesignWorkflowOperation } from '../src/design-workflows/http.js';

const host = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const typeGuid = '44444444-4444-4444-8444-444444444444';
const original = '55555555-5555-4555-8555-555555555555', copyA = '66666666-6666-4666-8666-666666666666', copyB = '77777777-7777-4777-8777-777777777777';
const signature = (digit: string) => 'sha256:' + digit.repeat(64);

function fixture(t: Parameters<typeof test>[1] extends (arg: infer T) => unknown ? T : never) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-gh-anchors-'));
  const service = new AiMoSessionService({
    dataDirectory: directory, initialize: true, publicUrl: 'http://localhost',
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }],
    piFactory: { history: () => [], open: async () => { throw new Error('No model'); } },
  });
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Anchors');
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const anchors = new GhAnchors(service.store, (a, p) => { service.project(a, p); }, service.artifacts);
  const deviceId = 'studio-device';
  const target: TargetAddress = { kind: 'host_selector', deviceId, hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhDocument', documentId };
  /** A completed, host-confirmed anchor execution whose typed result is `payload`. */
  const execution = (name: string, payload: Record<string, unknown>, options: { success?: boolean; target?: TargetAddress } = {}): string => {
    const executionId = id(), runId = id(), projectId = project.projectId;
    service.store.put('run', runId, { projectId, run: { runId } });
    const bytes = Buffer.from(JSON.stringify(payload)), ref = { artifactId: id(), version: 1 };
    const artifact: Artifact = { ...ref, projectId, name: 'result.json', mediaType: 'application/json', kind: 'json', size: bytes.length, contentHash: bytesHash(bytes), availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], sourceRunId: runId, sourceExecutionId: executionId, createdAt: now() } as Artifact;
    durableWrite(service.artifacts.path(ref), bytes, true); service.store.put('artifact', ref.artifactId + ':1', artifact);
    const success = options.success ?? true;
    const snapshot = { executionId, revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: success ? 'succeeded' : 'failed', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: now() }, artifactRefs: [ref], routerRunId: id() };
    const result = { sourceEvidence: 'router_response', snapshot, report: { success, status: success ? 'succeeded' : 'failed', code: '', summary: '', dataArtifactRef: ref } } as unknown as ExecutionResult;
    const row = { submit: { executionId, projectId, runId, conversationId: runId, agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), target: options.target ?? target, operationOrCode: { kind: 'operation', name, version: '1.0.0', parameters: {} }, inputBindings: [], requestDigest: 'sha256:' + '0'.repeat(64) }, snapshot, result, toolCallId: id(), toolDigest: 'x', sent: true, cancelRequested: false } as unknown as ExecutionRecord;
    service.store.put('execution', executionId, row);
    return executionId;
  };
  const facts = (instance: string, overrides: Record<string, unknown> = {}) => ({ InstanceGuid: instance, ComponentGuid: typeGuid, Nickname: 'window width', WireSignature: signature('a'), ...overrides });
  const setResult = (instance: string, generation = 3, overrides: Record<string, unknown> = {}) => ({ Accepted: true, Reason: '', Name: 'window width', DocumentId: documentId, CurrentGeneration: generation, FromInstanceGuid: '00000000-0000-0000-0000-000000000000', Anchor: facts(instance, overrides) });
  const rebindResult = (from: string, to: string, overrides: Record<string, unknown> = {}) => ({ ...setResult(to, 4, overrides), FromInstanceGuid: from });
  return { service, actor, projectId: project.projectId, anchors, execution, setResult, rebindResult };
}

const code = (value: string) => (error: unknown) => error instanceof CloudError && error.error.code === value;

test('the three anchor routes are part of the protocol and the design adapter', () => {
  for (const operation of ['listDesignGhAnchors', 'recordDesignGhAnchor', 'rebindDesignGhAnchor']) {
    assert.ok(routeRegistry.some(route => route.operationId === operation), operation);
    assert.ok(isDesignWorkflowOperation(operation), operation);
  }
});

test('a host-confirmed gh_anchor_set creates one record in the resource graph, once, under a revision CAS', t => {
  const f = fixture(t);
  const first = f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(original)), expectedRevision: 0 });
  assert.equal(first.revision, 1); assert.equal(first.instanceGuid, original); assert.equal(first.documentGeneration, 3);
  assert.match(first.resourceId, /^live:[0-9a-f]{40}$/);
  assert.deepEqual(f.anchors.list(f.actor, f.projectId), [first]);
  assert.deepEqual(resolveParameters(first), { Name: 'window width', InstanceGuid: original, ComponentGuid: typeGuid, Nickname: 'window width', WireSignature: signature('a') });

  const replayed = first.sourceExecutionId;
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: replayed, expectedRevision: 1 }), code('anchor_execution_consumed'));
  // A3 (Cloud half): a stale revision changes nothing.
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(copyA)), expectedRevision: 0 }), code('anchor_revision_stale'));
  assert.deepEqual(f.anchors.list(f.actor, f.projectId), [first]);
  const replaced = f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(copyA)), expectedRevision: 1 });
  assert.equal(replaced.revision, 2); assert.equal(replaced.instanceGuid, copyA); assert.equal(replaced.anchorId, first.anchorId);
});

test('a stale document generation reported by the host is refused and writes nothing (A3)', t => {
  const f = fixture(t);
  const stale = { Accepted: false, Reason: 'generation_mismatch', Name: 'window width', DocumentId: documentId, CurrentGeneration: 9, Anchor: null };
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', stale), expectedRevision: 0 }), code('anchor_generation_stale'));
  assert.deepEqual(f.anchors.list(f.actor, f.projectId), []);
});

test('two rebinds with the same expected revision: exactly one wins (A5)', t => {
  const f = fixture(t);
  f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(original)), expectedRevision: 0 });
  const a = f.execution('gh_anchor_rebind', f.rebindResult(original, copyA)), b = f.execution('gh_anchor_rebind', f.rebindResult(original, copyB));
  const outcomes = [a, b].map(executionId => { try { return f.anchors.rebind(f.actor, f.projectId, { executionId, expectedRevision: 1 }); } catch (error) { return error; } });
  const won = outcomes.filter((value): value is GhAnchorRecord => !(value instanceof Error));
  assert.equal(won.length, 1);
  assert.ok(code('anchor_revision_stale')(outcomes.find(value => value instanceof Error)));
  const [record] = f.anchors.list(f.actor, f.projectId);
  assert.equal(record!.revision, 2); assert.equal(record!.instanceGuid, won[0]!.instanceGuid);
  assert.deepEqual(rebindParameters(record!, copyB, 4), { Name: 'window width', FromInstanceGuid: record!.instanceGuid, ToInstanceGuid: copyB, ComponentGuid: typeGuid, Nickname: 'window width', DocumentGeneration: 4 });
});

test('a rebind never moves an anchor to a non-candidate, a missing anchor or from a stale instance', t => {
  const f = fixture(t);
  assert.throws(() => f.anchors.rebind(f.actor, f.projectId, { executionId: f.execution('gh_anchor_rebind', f.rebindResult(original, copyA)), expectedRevision: 1 }), code('anchor_not_found'));
  f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(original)), expectedRevision: 0 });
  assert.throws(() => f.anchors.rebind(f.actor, f.projectId, { executionId: f.execution('gh_anchor_rebind', f.rebindResult(original, copyA, { ComponentGuid: '88888888-8888-4888-8888-888888888888' })), expectedRevision: 1 }), code('anchor_not_a_candidate'));
  assert.throws(() => f.anchors.rebind(f.actor, f.projectId, { executionId: f.execution('gh_anchor_rebind', f.rebindResult(copyB, copyA)), expectedRevision: 1 }), code('anchor_revision_stale'));
  assert.equal(f.anchors.list(f.actor, f.projectId)[0]!.revision, 1);
});

test('only a complete, successful anchor execution of the same GH document is accepted', t => {
  const f = fixture(t);
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: 'missing', expectedRevision: 0 }), code('anchor_execution_not_found'));
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_resolve', f.setResult(original)), expectedRevision: 0 }), code('anchor_execution_invalid'));
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(original), { success: false }), expectedRevision: 0 }), code('anchor_execution_unconfirmed'));
  const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'studio-device', hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId };
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', f.setResult(original), { target: rhino }), expectedRevision: 0 }), code('anchor_execution_invalid'));
  assert.throws(() => f.anchors.record(f.actor, f.projectId, { executionId: f.execution('gh_anchor_set', { ...f.setResult(original), DocumentId: copyA }), expectedRevision: 0 }), code('anchor_result_invalid'));
  assert.deepEqual(f.anchors.list(f.actor, f.projectId), []);
});

test('A3 property: the pure CAS admits a write exactly at the current revision of an accepted host result', () => {
  let seed = 7;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const identity = { anchorId: 'a', projectId: 'p', resourceId: 'r', liveDocument: { deviceId: 'd', hostInstanceId: host, targetKind: 'Grasshopper' as const, documentId } };
  for (let i = 0; i < 500; i++) {
    const kind = random(2) ? 'set' : 'rebind';
    const current = random(4);
    const existing = current === 0 ? undefined : { ...identity, name: 'n', instanceGuid: original, componentGuid: typeGuid, nickname: 'n', wireSignature: signature('a'), revision: current, documentGeneration: 2, sourceExecutionId: 'e', updatedAt: now() } as GhAnchorRecord;
    const expected = random(4), accepted = random(4) !== 0, from = random(3) ? original : copyA;
    const host: GhAnchorHostWrite = { accepted, reason: accepted ? '' : 'generation_mismatch', name: 'n', documentId, currentGeneration: 5, fromInstanceGuid: from, ...(accepted ? { anchor: { instanceGuid: copyB, componentGuid: typeGuid, nickname: 'n', wireSignature: signature('b') } } : {}) };
    const before = JSON.stringify(existing);
    let next: GhAnchorRecord | undefined;
    try { next = nextAnchorRecord(kind, existing, expected, identity, host, 'x', now()); } catch (error) { assert.ok(error instanceof CloudError); }
    const admitted = accepted && (kind === 'set' ? expected === current : !!existing && expected === current && from === original);
    assert.equal(!!next, admitted, JSON.stringify({ kind, current, expected, accepted, from }));
    if (next) assert.equal(next.revision, current + 1);
    assert.equal(JSON.stringify(existing), before, 'the stored record is never mutated in place');
  }
});
