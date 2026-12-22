// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Property tests for the intent-link and two-primitive invariants of the design-workflow contracts
 * (openspec/changes/aimo-design-workflow-contracts/design.md, "2026-09-23 补充：意图连线与两种原语",
 * table W1–W11; task 8.7). Each property runs a seeded Park–Miller generator over several seeds so a
 * failure reproduces from the seed printed in its message. Graph-level properties drive the real
 * DesignResourceGraph over a real Store/Auth/Artifacts with a fake device-observation port; W11 drives
 * the real session service and canvas task areas with a recording model factory.
 *
 * W10 covers both halves: the recordFileRead/upload-hash property and, since task 8.6, the dispatch path in which
 * the real Connector adapter hashes the file it binds into the host call and the Cloud records that hash.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, designNodePrimitive, schemas } from '@aimo/contracts';
import type { Artifact, ArtifactRef, BoardCard, CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction, DesignFileVersion, DesignIntentPurpose, DesignLiveDocumentIdentity, DesignRelationContext, RunIntent, TargetAddress } from '@aimo/contracts';
import { Auth, type Actor } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { Store, CloudError, bytesHash, durableWrite } from '../src/store.js';
import { DesignResourceGraph, type DesignHostObservations } from '../src/design-workflows/resource-graph.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import { frozenIntentPrompt } from '../src/design-workflows/intent-links.js';
import type { ProjectGraphRelation, ProjectResource, WorkflowNode } from '../src/design-workflows/model.js';
import type { RunRecord } from '../src/records.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { publishParameterProgram } from '../src/parameter-programs.js';
import { actor as sessionActor, eventually, ManagedPiFactory, serviceAt } from './support/round2.js';
import { CanvasDocumentActions } from '../src/canvas/document-actions.js';
import { RouterAdapter, type RouterPort } from '../../connector/src/router.js';
import { DocumentPathLedger } from '../../connector/src/document-paths.js';
import { stableDeviceFileReads } from '../../connector/src/device-file-reads.js';
import { FakeArtifacts, hostId as connectorHost, documentId as connectorDocument, success as connectorSuccess } from '../../connector/test/helpers.js';

/** Park–Miller minimal standard generator: small, seedable and identical on every platform. */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  const int = (n: number) => Math.floor(next() * n);
  return {
    next, int, pick: <T>(values: readonly T[]): T => values[int(values.length)]!, chance: (p: number) => next() < p,
    shuffle: <T>(values: readonly T[]): T[] => { const out = [...values]; for (let i = out.length - 1; i > 0; i--) { const j = int(i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; },
    hex: (n: number) => Array.from({ length: n }, () => int(16).toString(16)).join(''),
  };
}
type Rng = ReturnType<typeof random>;
const SEEDS = [3, 17, 101, 4099, 65537, 777_777];
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const owner: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const stranger: Actor = { kind: 'user', principalId: 'stranger', sessionId: 'session', csrfToken: 'csrf' };
const PURPOSES: readonly DesignIntentPurpose[] = ['reference', 'constraint', 'input_data', 'iterated_from', 'compare', 'unspecified'];
const PROPAGATING = new Set<DesignIntentPurpose>(['iterated_from', 'input_data', 'constraint']);
const uuid = (rng: Rng) => `1${rng.hex(7)}-${rng.hex(4)}-4${rng.hex(3)}-8${rng.hex(3)}-${rng.hex(12)}`;
const sha = (bytes: string | Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const iso = (n: number) => new Date(Date.UTC(2026, 8, 1) + n * 1000).toISOString();

// ---- Graph fixture ---------------------------------------------------------------------------------------------

type EndpointKind = 'artifact' | 'upload' | 'device' | 'live' | 'task';
interface Endpoint { resourceId: string; kind: EndpointKind; projectId: string; ref?: ArtifactRef; identity?: DesignLiveDocumentIdentity; runId?: string; path?: string; secret: string }
interface DocumentFact { observed: boolean; generation?: number; filePath?: string }

function graphFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-w-properties-')), store = new Store(directory, true);
  const auth = new Auth(store, [
    { principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['p1', 'p2'], google: { subject: 'owner' } },
    { principalId: 'stranger', accountName: 'stranger', displayName: 'Stranger', projectIds: ['p3'], google: { subject: 'stranger' } },
  ]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const owned = new Set(['device-1', 'device-2']), online = new Set(['device-1', 'device-2']), documents = new Map<string, DocumentFact>();
  const docKey = (d: DesignLiveDocumentIdentity) => canonicalJson([d.deviceId, d.hostInstanceId, d.targetKind, d.documentId]);
  const deviceOnline = (a: Actor, projectId: string, deviceId: string) => {
    auth.authorize(a, projectId);
    if (!owned.has(deviceId)) throw new CloudError(403, 'device_forbidden', 'auth', 'Not this user\'s device.');
    return online.has(deviceId);
  };
  const hosts: DesignHostObservations = {
    deviceOnline,
    document: (a, projectId, identity) => { deviceOnline(a, projectId, identity.deviceId); return structuredClone(documents.get(docKey(identity)) ?? { observed: false }); },
  };
  const graph = new DesignResourceGraph(store, (a, p) => auth.authorize(a, p), artifacts, hosts);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  let counter = 0;
  const endpoints = new Map<string, Endpoint>();
  const next = () => ++counter;
  const artifact = (projectId: string, secret: string, name = `a${next()}.json`) => artifacts.createManaged(projectId, 'fixture-run', name, secret, 'json', 'application/json');
  const run = (projectId: string, runId = `run-${next()}`, artifactRefs: ArtifactRef[] = []) => { store.put('run', runId, { projectId, run: { runId, outcome: 'succeeded', artifactRefs } }); return runId; };
  /** Creates one endpoint card of the given kind through the real service. */
  const endpoint = (kind: EndpointKind, rng: Rng, projectId = 'p1', title = `Card ${next()}`): Endpoint => {
    const secret = `SECRET-CONTENT-${next()}-${rng.hex(8)}`;
    let value: Endpoint;
    if (kind === 'artifact') {
      const ref = artifact(projectId, secret);
      value = { resourceId: graph.create(owner, projectId, 'artifact', title, `res-${next()}`, ref).resourceId, kind, projectId, ref, secret };
    } else if (kind === 'upload') {
      const ref = artifact(projectId, secret);
      value = { resourceId: graph.create(owner, projectId, 'file', title, undefined, undefined, { location: { upload: ref } }).resourceId, kind, projectId, ref, secret };
    } else if (kind === 'device') {
      const path = `C:\\Projects\\SECRET-PATH-${next()}\\model.3dm`;
      const observedVersion: DesignFileVersion = { size: secret.length, mtime: iso(next()), sha256: sha(secret) };
      value = { resourceId: graph.create(owner, projectId, 'file', title, undefined, undefined, { location: { deviceId: rng.pick(['device-1', 'device-2']), path }, observedVersion }).resourceId, kind, projectId, path, secret };
    } else if (kind === 'live') {
      const identity: DesignLiveDocumentIdentity = { deviceId: rng.pick(['device-1', 'device-2']), hostInstanceId: uuid(rng), targetKind: rng.pick(['Rhino', 'Grasshopper'] as const), documentId: uuid(rng) };
      documents.set(docKey(identity), { observed: true, generation: 1 + rng.int(3) });
      value = { resourceId: graph.create(owner, projectId, 'live_document', title, undefined, undefined, { liveDocument: identity }).resourceId, kind, projectId, identity, secret };
    } else {
      const runId = run(projectId);
      value = { resourceId: graph.create(owner, projectId, 'task', title, undefined, undefined, { runId }).resourceId, kind, projectId, runId, secret };
    }
    endpoints.set(value.resourceId, value); return value;
  };
  let reader: string | undefined;
  /** Advances the endpoint's content version the way its source would: new artifact version, new file hash, newer document generation or new task outputs. */
  const bump = (resourceId: string, rng: Rng) => {
    const e = endpoints.get(resourceId)!;
    if (e.ref) {
      const latest = Math.max(...store.all<Artifact>('artifact').filter(a => a.artifactId === e.ref!.artifactId).map(a => a.version));
      const nextRef = { artifactId: e.ref.artifactId, version: latest + 1 };
      copyFileSync(artifacts.path(e.ref), artifacts.path(nextRef));
      store.put('artifact', `${nextRef.artifactId}:${nextRef.version}`, { ...artifacts.get(e.ref), version: nextRef.version });
    } else if (e.kind === 'device') {
      reader ??= run(e.projectId, 'reader-run');
      const bytes = `bytes-${rng.hex(16)}`;
      graph.recordFileRead(reader, resourceId, { size: bytes.length, mtime: iso(next()), sha256: sha(bytes) });
    } else if (e.identity) {
      const fact = documents.get(docKey(e.identity))!; fact.generation = (fact.generation ?? 0) + 1 + rng.int(2);
    } else {
      const record = store.require<RunRecord>('run', e.runId!);
      (record.run.artifactRefs as ArtifactRef[]).push({ artifactId: `out-${next()}`, version: 1 });
      store.put('run', e.runId!, record);
    }
  };
  const current = (resourceId: string) => store.require<ProjectResource>('design_resource', resourceId);
  const mutate = (resourceId: string, action: 'rename' | 'trash' | 'restore', title?: string) =>
    graph.mutate(owner, resourceId, { clientRequestId: `m${next()}`, expectedRevision: current(resourceId).revision, action, ...(title ? { title } : {}) });
  const link = (projectId: string, source: string, target: string, rng: Rng, extra: { purpose?: DesignIntentPurpose; provenance?: 'user' | 'decision_gate'; note?: string; sketch?: ArtifactRef } = {}) =>
    graph.relate(owner, projectId, {
      relationId: `link-${next()}`, kind: 'references', sourceResourceId: source, targetResourceId: target, purpose: extra.purpose ?? rng.pick(PURPOSES), provenance: extra.provenance ?? 'user',
      ...(extra.note ? { note: extra.note } : {}), ...(extra.sketch ? { sketchAnnotationRef: extra.sketch } : {}),
    });
  const context = (projectId: string, inputResourceIds: string[], inputArtifactRefs: ArtifactRef[] = [], a: Actor = owner) =>
    graph.relationContext(a, projectId, { inputResourceIds, inputArtifactRefs, selectionRefs: [] });
  const relations = (projectId = 'p1') => graph.list(owner, projectId).relations;
  /** Rewrites every row of a bucket in a new order, so rowid order (Store.all order) changes while content stays identical. */
  const reshuffle = (bucket: string, key: (value: any) => string, rng: Rng) => {
    const rows = store.all<any>(bucket);
    store.transaction(() => { for (const row of rows) store.delete(bucket, key(row)); for (const row of rng.shuffle(rows)) store.put(bucket, key(row), row); });
  };
  return { directory, store, auth, artifacts, graph, hosts, documents, owned, online, docKey, endpoints, endpoint, bump, current, mutate, link, context, relations, reshuffle, artifact, run, next };
}
type GraphFixture = ReturnType<typeof graphFixture>;
const KINDS: readonly EndpointKind[] = ['artifact', 'upload', 'device', 'live', 'task'];
const endpointIds = (value: DesignRelationContext) => new Set(value.links.flatMap(item => [item.source.resourceId, item.target.resourceId]));
const linkIds = (value: DesignRelationContext) => value.links.map(item => item.relationId);
/** Independent oracle: undirected one-hop neighbourhood of the inputs; links touching it. */
function expectedLinks(inputs: Set<string>, links: Array<{ relationId: string; sourceResourceId: string; targetResourceId: string }>): string[] {
  const near = new Set(inputs);
  for (const l of links) { if (inputs.has(l.sourceResourceId)) near.add(l.targetResourceId); if (inputs.has(l.targetResourceId)) near.add(l.sourceResourceId); }
  return links.filter(l => near.has(l.sourceResourceId) || near.has(l.targetResourceId)).map(l => l.relationId).sort();
}

// ---- W1 --------------------------------------------------------------------------------------------------------

test('W1: a fixed authorized snapshot yields identical canonical relationContext bytes; title, version, access and link edits change it exactly when they touch it (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const cards = Array.from({ length: 6 + rng.int(4) }, () => f.endpoint(rng.pick(KINDS), rng));
    const ids = cards.map(card => card.resourceId);
    for (let i = 0, n = 5 + rng.int(8); i < n; i++) {
      const [a, b] = rng.shuffle(ids);
      f.link('p1', a!, b!, rng, rng.chance(.4) ? { note: `note ${i}` } : {});
    }
    // Noise that must never enter the context: unconfirmed suggestions and plain navigation relations.
    for (let i = 0; i < 2; i++) { const [a, b] = rng.shuffle(ids); f.link('p1', a!, b!, rng, { provenance: 'decision_gate' }); }
    { const [a, b] = rng.shuffle(ids); f.graph.relate(owner, 'p1', { relationId: `nav-${seed}`, kind: 'navigates_to', sourceResourceId: a!, targetResourceId: b! }); }
    const inputs = rng.shuffle(cards).slice(0, 1 + rng.int(3));
    // Some inputs are named as cards, artifact-backed ones may instead arrive as their artifact reference.
    const byRef = inputs.filter(card => card.ref && rng.chance(.5));
    const input = () => ({ ids: inputs.filter(card => !byRef.includes(card)).map(card => card.resourceId), refs: byRef.map(card => card.ref!) });
    const bytes = () => { const i = input(); return canonicalJson(f.context('p1', i.ids, i.refs)); };
    const base = bytes();
    // Same snapshot: shuffled store order, duplicate placements (idempotent re-creation) and duplicated/shuffled input lists.
    f.reshuffle('design_resource', row => row.resourceId, rng); f.reshuffle('design_graph_relation', row => row.relationId, rng);
    for (const card of cards) if (card.kind === 'live') f.graph.create(owner, 'p1', 'live_document', 'Another placement', undefined, undefined, { liveDocument: card.identity! });
    for (const card of cards) if (card.kind === 'task') f.graph.create(owner, 'p1', 'task', 'Another placement', undefined, undefined, { runId: card.runId! });
    const i = input();
    assert.equal(canonicalJson(f.context('p1', rng.shuffle([...i.ids, ...i.ids]), rng.shuffle([...i.refs, ...i.refs]))), base, `${at}: same snapshot, different storage order`);
    assert.equal(bytes(), base, at);
    // Sensitivity: each single change alters the bytes exactly when it touches a context endpoint or link.
    let before = base;
    for (let step = 0; step < 8; step++) {
      const target = rng.pick(cards), op = rng.pick(['rename', 'bump', 'trash', 'note'] as const), label = `${at} step ${step} ${op} ${target.kind}`;
      const parsed = JSON.parse(before) as DesignRelationContext;
      if (op === 'note') {
        const all = f.store.all<ProjectGraphRelation>('design_graph_relation').filter(r => r.purpose && r.provenance === 'user' && !f.current(r.sourceResourceId).trashedAt && !f.current(r.targetResourceId).trashedAt);
        if (!all.length) continue;
        const edited = rng.pick(all);
        f.graph.relate(owner, 'p1', { relationId: edited.relationId, expectedRevision: edited.revision, kind: 'references', sourceResourceId: edited.sourceResourceId, targetResourceId: edited.targetResourceId, purpose: edited.purpose!, provenance: 'user', note: `edited ${step} ${rng.hex(4)}` });
        const after = bytes();
        assert.equal(after !== before, linkIds(parsed).includes(edited.relationId), label); before = after; continue;
      }
      const trashed = !!f.current(target.resourceId).trashedAt;
      if (op === 'rename') f.mutate(target.resourceId, 'rename', `Renamed ${seed}-${step}`);
      else if (op === 'bump') f.bump(target.resourceId, rng);
      else f.mutate(target.resourceId, trashed ? 'restore' : 'trash');
      if (op === 'trash' && !trashed && inputs.includes(target) && !byRef.includes(target)) {
        assert.throws(() => bytes(), denied('resource_trashed'), `${label}: a trashed input card is refused`);
        f.mutate(target.resourceId, 'restore'); before = bytes(); continue;
      }
      const after = bytes(), parsedAfter = JSON.parse(after) as DesignRelationContext;
      // Access changes may also move the card in or out of the input set (an input named by artifact reference is dropped, not refused).
      const touched = endpointIds(parsed).has(target.resourceId) || endpointIds(parsedAfter).has(target.resourceId)
        || op === 'trash' && (parsed.inputResourceIds.includes(target.resourceId) || parsedAfter.inputResourceIds.includes(target.resourceId));
      assert.equal(after !== before, touched, `${label}: bytes change iff the card is a context endpoint`);
      before = after;
    }
  }
});

// ---- W2 --------------------------------------------------------------------------------------------------------

test('W2: an accepted run keeps its frozen relationContext and prompt bytes under any later link edit or delete (property)', t => {
  let differed = 0;
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const cards = Array.from({ length: 5 + rng.int(4) }, () => f.endpoint(rng.pick(['artifact', 'live', 'task', 'device'] as const), rng));
    const ids = cards.map(card => card.resourceId);
    for (let i = 0, n = 5 + rng.int(6); i < n; i++) { const [a, b] = rng.shuffle(ids); f.link('p1', a!, b!, rng, { note: `n${i}` }); }
    const intent: RunIntent = { clientRequestId: `req-${seed}`, intent: 'Revise the facade', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], inputResourceIds: rng.shuffle(ids).slice(0, 2) };
    const frozen = f.graph.freezeRunIntent(owner, 'p1', intent);
    assert.ok(frozen.relationContext, at);
    const runId = `accepted-${seed}`;
    f.store.put('run', runId, { projectId: 'p1', run: { runId, frozenInput: frozen, artifactRefs: [], outcome: null } });
    const bytes = canonicalJson(frozen.relationContext), prompt = frozenIntentPrompt(frozen);
    for (let step = 0; step < 10; step++) {
      const all = f.store.all<ProjectGraphRelation>('design_graph_relation').filter(r => r.owner === 'user');
      const op = all.length ? rng.pick(['edit', 'delete', 'add', 'rename', 'bump'] as const) : 'add';
      if (op === 'edit') { const r = rng.pick(all); f.graph.relate(owner, 'p1', { relationId: r.relationId, expectedRevision: r.revision, kind: 'references', sourceResourceId: r.sourceResourceId, targetResourceId: r.targetResourceId, purpose: rng.pick(PURPOSES), provenance: 'user', note: `later ${step}` }); }
      else if (op === 'delete') { const r = rng.pick(all); f.graph.remove(owner, 'p1', r.relationId, r.revision); }
      else if (op === 'add') { const [a, b] = rng.shuffle(ids); f.link('p1', a!, b!, rng); }
      else if (op === 'rename') f.mutate(rng.pick(ids), 'rename', `Later ${step}`);
      else f.bump(rng.pick(ids), rng);
      const stored = f.store.require<RunRecord>('run', runId).run.frozenInput;
      assert.equal(canonicalJson(stored.relationContext), bytes, `${at} step ${step} ${op}: frozen context changed`);
      assert.equal(frozenIntentPrompt(stored), prompt, `${at} step ${step} ${op}: model prompt changed`);
    }
    if (canonicalJson(f.context('p1', intent.inputResourceIds!)) !== bytes) differed++;
  }
  assert.ok(differed >= SEEDS.length - 1, 'the edits changed the live context, so the frozen one was really exercised');
});

// ---- W3 --------------------------------------------------------------------------------------------------------

test('W3: an endpoint version bump makes its links stale; reconfirming binds the new versions and leaves earlier runs unchanged (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const cards = Array.from({ length: 4 + rng.int(3) }, () => f.endpoint(rng.pick(KINDS), rng));
    const ids = cards.map(card => card.resourceId);
    for (let i = 0, n = 4 + rng.int(5); i < n; i++) { const [a, b] = rng.shuffle(ids); f.link('p1', a!, b!, rng); }
    const frozen = f.graph.freezeRunIntent(owner, 'p1', { clientRequestId: 'old', intent: 'Old run', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], inputResourceIds: ids });
    const oldBytes = canonicalJson(frozen.relationContext);
    for (let step = 0; step < 12; step++) {
      const graph = f.graph.list(owner, 'p1'), version = new Map(graph.resources.map(r => [r.resourceId, r.contentVersion]));
      const links = graph.relations.filter(r => r.purpose);
      const label = `${at} step ${step}`;
      for (const l of links) {
        assert.ok(l.sourceVersion && l.targetVersion, `${label}: every confirmed link binds both versions`);
        assert.equal(l.stale, l.sourceVersion !== version.get(l.sourceResourceId) || l.targetVersion !== version.get(l.targetResourceId), `${label}: ${l.relationId} stale iff a bound version differs`);
      }
      const stale = links.filter(l => l.stale);
      if (stale.length && rng.chance(.5)) {
        const l = rng.pick(stale), confirm = (sourceVersion: string, targetVersion: string): ProjectGraphRelation => f.graph.relate(owner, 'p1', { relationId: l.relationId, expectedRevision: l.revision, kind: 'references', sourceResourceId: l.sourceResourceId, targetResourceId: l.targetResourceId, purpose: l.purpose!, provenance: 'user', sourceVersion, targetVersion });
        // Confirming against the outdated versions is refused and changes nothing.
        assert.throws(() => confirm(l.sourceVersion!, l.targetVersion!), denied('relation_version_stale'), label);
        const rebound = confirm(version.get(l.sourceResourceId)!, version.get(l.targetResourceId)!);
        assert.equal(rebound.sourceVersion, version.get(l.sourceResourceId), `${label}: reconfirm binds the current source version`); assert.equal(rebound.targetVersion, version.get(l.targetResourceId), `${label}: reconfirm binds the current target version`);
        assert.equal(f.relations().find(r => r.relationId === l.relationId)!.stale, false, `${label}: reconfirmed link is current`);
      } else {
        const bumped = rng.pick(ids), before = version.get(bumped);
        f.bump(bumped, rng);
        const after = f.graph.list(owner, 'p1');
        assert.notEqual(after.resources.find(r => r.resourceId === bumped)!.contentVersion, before, `${label}: bump changes the content version`);
        for (const l of after.relations.filter(r => r.purpose && (r.sourceResourceId === bumped || r.targetResourceId === bumped))) assert.equal(l.stale, true, `${label}: ${l.relationId} touches the bumped card`);
      }
      assert.equal(canonicalJson(frozen.relationContext), oldBytes, `${label}: earlier run's context is untouched`);
    }
  }
});

// ---- W4 --------------------------------------------------------------------------------------------------------

test('W4: deleting one link leaves every other link on the same endpoints unchanged (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const hub = f.endpoint(rng.pick(KINDS), rng), sink = f.endpoint(rng.pick(KINDS), rng);
    const leaves = Array.from({ length: 3 + rng.int(3) }, () => f.endpoint(rng.pick(KINDS), rng));
    // One-to-many from the hub, many-to-one into the sink, and parallel links on the same pair.
    for (const leaf of leaves) { const [x, y] = rng.shuffle([hub.resourceId, leaf.resourceId]); f.link('p1', x!, y!, rng); }
    for (const leaf of leaves) if (rng.chance(.7)) f.link('p1', leaf.resourceId, sink.resourceId, rng);
    for (let i = 0; i < 2; i++) f.link('p1', hub.resourceId, sink.resourceId, rng, { note: `parallel ${i}` });
    const stored = () => new Map(f.store.all<ProjectGraphRelation>('design_graph_relation').map(r => [r.relationId, canonicalJson(r)]));
    while (f.store.all('design_graph_relation').length) {
      const before = stored(), projected = new Map(f.relations().map(r => [r.relationId, canonicalJson(r)]));
      const victim = f.store.require<ProjectGraphRelation>('design_graph_relation', rng.pick([...before.keys()]));
      f.graph.remove(owner, 'p1', victim.relationId, victim.revision);
      const after = stored();
      assert.deepEqual([...after.keys()].sort(), [...before.keys()].filter(k => k !== victim.relationId).sort(), `${at}: only ${victim.relationId} is gone`);
      for (const [k, v] of after) assert.equal(v, before.get(k), `${at}: ${k} unchanged`);
      for (const r of f.relations()) assert.equal(canonicalJson(r), projected.get(r.relationId), `${at}: projection of ${r.relationId} unchanged`);
    }
  }
});

// ---- W5 --------------------------------------------------------------------------------------------------------

test('W5: every workflow node is exactly one of file resource or operation, for every contract kind and every saved workflow (property)', t => {
  const defs = schemas as unknown as Record<string, any>;
  const kinds: WorkflowNode['kind'][] = defs.DesignWorkflowNode.properties.kind.enum;
  assert.deepEqual([...defs.DesignWorkflowNode.properties.primitive.enum].sort(), ['file_resource', 'operation']);
  assert.deepEqual(kinds.filter(kind => designNodePrimitive(kind) === 'file_resource'), ['resource'], 'only a resource node is a file resource');
  const directory = mkdtempSync(join(tmpdir(), 'aimo-w5-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const authorize = (a: Actor, projectId: string) => { if (a.kind !== 'user' || a.principalId !== 'owner' || projectId !== 'p1') throw new CloudError(403, 'project_forbidden', 'auth', 'forbidden'); };
  const workflows = new DesignWorkflows(store, authorize);
  store.put('artifact', 'input-file:1', { artifactId: 'input-file', version: 1, projectId: 'p1', name: 'site.3dm', mediaType: 'application/octet-stream', kind: 'model', availability: 'available', parentRefs: [] });
  const child = workflows.create(owner, 'p1', 'Child');
  workflows.update(owner, child.workflow.workflowId, { expectedRevision: 0, title: 'Child', nodes: [{ instanceId: 'work', kind: 'action', title: 'Work', ports: [] }], relations: [], publicPorts: [] });
  const childVersion = workflows.publish(owner, child.workflow.workflowId, 1);
  const saved: WorkflowNode[][] = [];
  for (const seed of SEEDS) {
    const rng = random(seed), flow = workflows.create(owner, 'p1', `Generated ${seed}`);
    let revision = 0;
    for (let attempt = 0; attempt < 6; attempt++) {
      const nodes: WorkflowNode[] = Array.from({ length: 1 + rng.int(6) }, (_, i) => {
        const kind = rng.pick(['action', 'adapter', 'resource', 'subworkflow'] as const);
        const claim = rng.pick([undefined, 'file_resource', 'operation'] as const);
        return { instanceId: `n${i}`, kind, title: `${kind} ${i}`, ports: [], ...(kind === 'resource' ? { resourceRef: { resourceId: 'input-file' } } : {}), ...(kind === 'subworkflow' ? { workflowRef: { workflowId: child.workflow.workflowId, version: childVersion.version } } : {}), ...(claim ? { primitive: claim } : {}) } as WorkflowNode;
      });
      const mismatched = nodes.some(node => node.primitive !== undefined && node.primitive !== designNodePrimitive(node.kind));
      const save = () => workflows.update(owner, flow.workflow.workflowId, { expectedRevision: revision, title: `Generated ${seed}`, nodes, relations: [], publicPorts: [] });
      if (mismatched) { assert.throws(save, denied('workflow_node_primitive_invalid'), `seed ${seed} attempt ${attempt}: a node claiming the other primitive is refused`); continue; }
      revision = save().revision;
    }
    saved.push(workflows.read(owner, flow.workflow.workflowId).draft.nodes);
  }
  // Every stored node (existing child and all generated ones) presents as exactly one primitive, consistent with its kind.
  for (const nodes of [...saved, workflows.read(owner, child.workflow.workflowId).draft.nodes]) for (const node of nodes) {
    const primitive = designNodePrimitive(node.kind);
    assert.ok(primitive === 'file_resource' || primitive === 'operation');
    assert.equal(primitive === 'file_resource', node.kind === 'resource');
    if (node.primitive !== undefined) assert.equal(node.primitive, primitive, `${node.instanceId}: stored primitive matches its kind`);
  }
});

// ---- W6 --------------------------------------------------------------------------------------------------------

test('W6: with input {A} on a chain A–B–C–D the context holds exactly A–B and B–C, whatever the chain length, directions and branches (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const chain = Array.from({ length: 4 + rng.int(5) }, () => f.endpoint(rng.pick(['artifact', 'live', 'task'] as const), rng).resourceId);
    const all: ProjectGraphRelation[] = [];
    const join2 = (a: string, b: string) => { const r = rng.chance(.5) ? f.link('p1', a, b, rng) : f.link('p1', b, a, rng); all.push(r); return r; };
    const chainLinks = chain.slice(1).map((id, i) => join2(chain[i]!, id));
    // Branches hanging off random chain cards, one or two cards long.
    for (let b = 0, n = rng.int(4); b < n; b++) {
      let from = rng.pick(chain);
      for (let k = 0, len = 1 + rng.int(2); k < len; k++) { const card = f.endpoint(rng.pick(['artifact', 'live'] as const), rng).resourceId; join2(from, card); from = card; }
    }
    const value = f.context('p1', [chain[0]!]);
    assert.deepEqual([...linkIds(value)].sort(), expectedLinks(new Set([chain[0]!]), all), `${at}: one undirected hop around the input`);
    assert.deepEqual(chainLinks.filter(r => linkIds(value).includes(r.relationId)).map(r => r.relationId), chainLinks.slice(0, 2).map(r => r.relationId), `${at}: exactly A–B and B–C of the chain`);
    assert.deepEqual(value.inputResourceIds, [chain[0]!], at);
    for (const l of value.links) { assert.equal(l.source.inInputSet, l.source.resourceId === chain[0], at); assert.equal(l.target.inInputSet, l.target.resourceId === chain[0], at); }
  }
});

// ---- W7 --------------------------------------------------------------------------------------------------------

test('W7: relation context never escalates access: forbidden, cross-project and trashed endpoints and their links are absent and neighbours leak no content or far sketches (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const a = f.endpoint(rng.pick(KINDS), rng), neighbours = Array.from({ length: 2 + rng.int(2) }, () => f.endpoint(rng.pick(KINDS), rng));
    const far = f.endpoint(rng.pick(KINDS), rng);
    const sketch = f.artifact('p1', 'SKETCH-BYTES'), foreignSketch = f.artifact('p3', 'FOREIGN-SKETCH');
    const allowed: ProjectGraphRelation[] = [];
    for (const n of neighbours) { const [x, y] = rng.shuffle([a.resourceId, n.resourceId]); allowed.push(f.link('p1', x!, y!, rng, rng.chance(.5) ? { sketch } : {})); }
    const hop2 = f.link('p1', rng.pick(neighbours).resourceId, far.resourceId, rng, { sketch }); allowed.push(hop2);
    const forbidden: string[] = [], absent: string[] = [], forged: string[] = [];
    const attach = () => rng.pick([a, ...neighbours]).resourceId;
    const forge = (source: string, target: string, sketchRef?: ArtifactRef) => {
      const relationId = `forged-${f.next()}`, stamp = iso(0);
      f.store.put('design_graph_relation', relationId, { relationId, projectId: 'p1', kind: 'references', sourceResourceId: source, targetResourceId: target, owner: 'user', purpose: rng.pick(PURPOSES), provenance: 'user', revision: 0, createdAt: stamp, updatedAt: stamp, ...(sketchRef ? { sketchAnnotationRef: sketchRef } : {}) } satisfies ProjectGraphRelation);
      forged.push(relationId); return relationId;
    };
    const forgeResource = (projectId: string, fields: Partial<ProjectResource>) => {
      const resourceId = `forbidden-${f.next()}`, stamp = iso(0);
      f.store.put('design_resource', resourceId, { resourceId, projectId, kind: 'artifact', title: `FORBIDDEN-TITLE-${resourceId}`, revision: 0, createdAt: stamp, updatedAt: stamp, ...fields } satisfies ProjectResource);
      forbidden.push(resourceId); return resourceId;
    };
    for (let i = 0, n = 2 + rng.int(4); i < n; i++) {
      const kind = rng.pick(['trashed', 'cross_project', 'unauthorized_content', 'unavailable_content', 'foreign_task', 'unconfirmed'] as const);
      if (kind === 'trashed') { const card = f.endpoint(rng.pick(KINDS), rng); f.link('p1', attach(), card.resourceId, rng); f.mutate(card.resourceId, 'trash'); forbidden.push(card.resourceId); }
      else if (kind === 'cross_project') { const other = f.endpoint(rng.pick(['artifact', 'live', 'task'] as const), rng, 'p2'); forbidden.push(other.resourceId); forge(attach(), other.resourceId); }
      else if (kind === 'unauthorized_content') forge(attach(), forgeResource('p1', { artifactRef: f.artifact('p3', 'STRANGER-BYTES') }));
      else if (kind === 'unavailable_content') { const ref = f.artifact('p1', 'PENDING-BYTES'); f.store.put('artifact', `${ref.artifactId}:1`, { ...f.artifacts.get(ref), availability: 'pending' }); forge(forgeResource('p1', { artifactRef: ref }), attach()); }
      else if (kind === 'foreign_task') forge(attach(), forgeResource('p1', { kind: 'task', runId: f.run('p2') }));
      else { const card = f.endpoint(rng.pick(KINDS), rng); absent.push(card.resourceId); f.link('p1', attach(), card.resourceId, rng, { provenance: 'decision_gate' }); }
    }
    // A link between allowed cards whose sketch belongs to a project the user cannot read.
    const foreignSketchLink = forge(a.resourceId, rng.pick(neighbours).resourceId, foreignSketch); allowed.push(f.store.require('design_graph_relation', foreignSketchLink));
    // A link in another project between these same cards never counts either.
    f.store.put('design_graph_relation', `other-project-${seed}`, { ...f.store.require<ProjectGraphRelation>('design_graph_relation', allowed[0]!.relationId), relationId: `other-project-${seed}`, projectId: 'p2' });
    const value = f.context('p1', [a.resourceId]), text = canonicalJson(value);
    assert.deepEqual([...linkIds(value)].sort(), expectedLinks(new Set([a.resourceId]), allowed), `${at}: exactly the permitted links`);
    for (const id of [...forbidden, ...absent]) assert.ok(!text.includes(id), `${at}: card ${id} leaked`);
    assert.ok(!/FORBIDDEN-TITLE|SECRET-CONTENT|SECRET-PATH|SKETCH-BYTES|STRANGER-BYTES|PENDING-BYTES|device-[12]/.test(text), `${at}: no content, path, device or forbidden title leaks`);
    for (const l of value.links) {
      for (const e of [l.source, l.target]) assert.deepEqual(Object.keys(e).filter(k => !['resourceId', 'kind', 'title', 'version', 'inInputSet'].includes(k)), [], `${at}: endpoint carries metadata only`);
      if (l.relationId === hop2.relationId) assert.equal(l.sketchAnnotationRef, undefined, `${at}: a second-hop sketch is not disclosed`);
      if (l.relationId === foreignSketchLink) assert.equal(l.sketchAnnotationRef, undefined, `${at}: an unreadable sketch is not disclosed`);
      if (l.sketchAnnotationRef) assert.deepEqual(l.sketchAnnotationRef, sketch, at);
    }
    // Asking for forbidden cards directly is refused rather than filtered.
    assert.throws(() => f.context('p1', [a.resourceId], [], stranger), denied('project_forbidden'), at);
    for (const id of forbidden) assert.throws(() => f.context('p1', [id]), (e: unknown) => denied('resource_forbidden')(e) || denied('resource_trashed')(e), `${at}: ${id} as input`);
  }
});

// ---- W8 --------------------------------------------------------------------------------------------------------

test('W8: placements of one document, task or path share one resource; different host documents never merge; creation is idempotent (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const hostsIds = [uuid(rng), uuid(rng)], docs = [uuid(rng), uuid(rng), uuid(rng)];
    type Identity = { kind: 'live'; identity: DesignLiveDocumentIdentity } | { kind: 'task'; runId: string } | { kind: 'path'; deviceId: string; path: string };
    const identities: Identity[] = [];
    for (const deviceId of ['device-1', 'device-2']) for (const hostInstanceId of hostsIds) for (const documentId of docs.slice(0, 2)) for (const targetKind of ['Rhino', 'Grasshopper'] as const) if (rng.chance(.5)) {
      const identity = { deviceId, hostInstanceId, targetKind, documentId };
      f.documents.set(f.docKey(identity), { observed: true, generation: 1 }); identities.push({ kind: 'live', identity });
    }
    // A reopened copy of a document is a different document identity even with the same title.
    { const identity = { deviceId: 'device-1', hostInstanceId: hostsIds[0]!, targetKind: 'Rhino' as const, documentId: docs[2]! }; f.documents.set(f.docKey(identity), { observed: true, generation: 1 }); identities.push({ kind: 'live', identity }); }
    for (let i = 0; i < 2; i++) identities.push({ kind: 'task', runId: f.run('p1') });
    for (const deviceId of ['device-1', 'device-2']) for (const path of ['C:\\p\\a.3dm', 'C:\\p\\b.3dm']) if (rng.chance(.6)) identities.push({ kind: 'path', deviceId, path });
    const create = (value: Identity, title: string): ProjectResource => value.kind === 'live' ? f.graph.create(owner, 'p1', 'live_document', title, undefined, undefined, { liveDocument: value.identity })
      : value.kind === 'task' ? f.graph.create(owner, 'p1', 'task', title, undefined, undefined, { runId: value.runId })
        : f.graph.create(owner, 'p1', 'file', title, undefined, undefined, { location: { deviceId: value.deviceId, path: value.path } });
    // Interleaved placements and replays of the same creation, with varying titles.
    const seen = new Map<number, ProjectResource>();
    const requests = rng.shuffle(identities.flatMap((_, i) => Array.from({ length: 1 + rng.int(4) }, () => i)));
    for (const i of requests) {
      const made = create(identities[i]!, `Placement ${f.next()}`);
      const first = seen.get(i);
      if (first) assert.deepEqual(made, first, `${at}: replay of identity ${i} returns the same resource unchanged`);
      else seen.set(i, made);
    }
    const ids = [...seen.values()].map(r => r.resourceId);
    assert.equal(new Set(ids).size, identities.length, `${at}: distinct identities never merge`);
    assert.equal(f.store.all<ProjectResource>('design_resource').length, identities.length, `${at}: one row per identity`);
    for (const r of seen.values()) assert.equal(f.current(r.resourceId).revision, 0, at);
    // A client-chosen id cannot fork a canonical identity.
    assert.throws(() => f.graph.create(owner, 'p1', 'task', 'fork', 'my-own-id', undefined, { runId: (identities.find(v => v.kind === 'task') as { runId: string }).runId }), denied('resource_identity_conflict'), at);
    // Same-path placements share a resource, but a second live copy cannot displace the first.
    const path = `C:\\Projects\\shared-${seed}.3dm`, opened = [0, 1].map(() => ({ deviceId: 'device-1', hostInstanceId: uuid(rng), targetKind: 'Rhino' as const, documentId: uuid(rng) }));
    for (const identity of opened) f.documents.set(f.docKey(identity), { observed: true, generation: 1, filePath: path });
    const fromFirst = f.graph.create(owner, 'p1', 'file', 'model.3dm', undefined, undefined, { fromDocument: opened[0]! });
    const fromSecond = f.graph.create(owner, 'p1', 'file', 'model copy.3dm', undefined, undefined, { fromDocument: opened[1]! });
    assert.equal(fromSecond.resourceId, fromFirst.resourceId, at); assert.equal(fromSecond.revision, 0, at); assert.deepEqual(fromSecond.liveDocument, opened[0], at);
    assert.equal(f.graph.create(owner, 'p1', 'file', 'typed path', undefined, undefined, { location: { deviceId: 'device-1', path } }).resourceId, fromFirst.resourceId, at);
  }
});

// ---- W9 --------------------------------------------------------------------------------------------------------

test('W9: staleness depends only on content version or document generation, never on titles; cyclic link graphs terminate and schedule no writes (property)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const cards = Array.from({ length: 4 + rng.int(6) }, () => f.endpoint(rng.pick(KINDS), rng)), ids = cards.map(c => c.resourceId);
    // A directed cycle through every card plus random chords, mostly with propagating purposes.
    ids.forEach((id, i) => f.link('p1', id, ids[(i + 1) % ids.length]!, rng, { purpose: rng.pick(['iterated_from', 'input_data', 'constraint', 'reference'] as const) }));
    for (let i = 0, n = rng.int(5); i < n; i++) { const [x, y] = rng.shuffle(ids); f.link('p1', x!, y!, rng); }
    const guarded = () => canonicalJson(['design_graph_relation', 'execution', 'run', 'design_workflow_run'].map(bucket => f.store.all(bucket)));
    const bumped = new Set<string>();
    for (let step = 0; step < 10; step++) {
      const label = `${at} step ${step}`;
      if (rng.chance(.6)) f.mutate(rng.pick(ids), 'rename', `Only a new name ${step}-${rng.hex(3)}`);
      else { const id = rng.pick(ids); f.bump(id, rng); bumped.add(id); }
      const before = guarded();
      const listed: ProjectGraphRelation[] = f.graph.list(owner, 'p1').relations, value = f.context('p1', [rng.pick(ids)]);
      assert.equal(guarded(), before, `${label}: computing staleness writes no relation, run or execution`);
      const confirmed = listed.filter(r => r.purpose && r.provenance === 'user');
      for (const r of confirmed) assert.equal(r.stale, bumped.has(r.sourceResourceId) || bumped.has(r.targetResourceId), `${label}: ${r.relationId} stale iff a content version moved`);
      for (const l of value.links) assert.equal(l.stale, bumped.has(l.source.resourceId) || bumped.has(l.target.resourceId), label);
      // Affected downstream is the finite reachable set along propagating links from the stale link's target.
      const downstream = new Map<string, string[]>();
      for (const r of confirmed) if (PROPAGATING.has(r.purpose!)) downstream.set(r.sourceResourceId, [...(downstream.get(r.sourceResourceId) ?? []), r.targetResourceId]);
      for (const r of confirmed.filter(r => r.stale)) {
        const reach = new Set<string>(), pending = [r.targetResourceId];
        while (pending.length) { const c = pending.pop()!; if (reach.has(c)) continue; reach.add(c); pending.push(...(downstream.get(c) ?? [])); }
        assert.deepEqual(r.affectedResourceIds, PROPAGATING.has(r.purpose!) ? [...reach].sort() : [], label);
      }
    }
  }
});

// ---- W10 -------------------------------------------------------------------------------------------------------

test('W10: a recorded file read keeps the hash of the bytes read; a differing hash becomes the new resource version and makes its links stale (property; recordFileRead part)', t => {
  for (const seed of SEEDS) {
    const rng = random(seed), f = graphFixture(t), at = `seed ${seed}`;
    const file = f.endpoint('device', rng), other = f.endpoint(rng.pick(['artifact', 'live'] as const), rng);
    const [x, y] = rng.shuffle([file.resourceId, other.resourceId]), linkRel = f.link('p1', x!, y!, rng);
    const runs: string[] = [];
    let observed = f.current(file.resourceId).observedVersion!, stale = false;
    const history: string[] = [observed.sha256];
    for (let step = 0; step < 8; step++) {
      const label = `${at} step ${step}`;
      // Either the file is unchanged since observation, or someone edited it between observation and dispatch.
      const bytes = rng.chance(.4) ? file.secret : `edited-${rng.hex(12)}`;
      const read: DesignFileVersion = bytes === file.secret ? structuredClone(f.current(file.resourceId).observedVersion!) : { size: Buffer.byteLength(bytes), mtime: iso(f.next()), sha256: sha(bytes) };
      // Each dispatch is its own run; a replayed report of the same run is idempotent.
      const runId = f.run('p1'); runs.push(runId);
      const receipt = f.graph.recordFileRead(runId, file.resourceId, read);
      assert.equal(receipt.read.sha256, read.sha256, `${label}: the record holds the hash of the bytes read`);
      assert.deepEqual(f.graph.recordFileRead(runId, file.resourceId, read), receipt, `${label}: a replayed report is idempotent`);
      assert.deepEqual(f.graph.fileReads(runId).map(r => r.read), [read], label);
      const changed = canonicalJson(read) !== canonicalJson(observed);
      assert.equal(receipt.changed, changed, label);
      if (changed) { observed = read; stale = true; if (!history.includes(read.sha256)) history.push(read.sha256); }
      const resource: ProjectResource = f.graph.list(owner, 'p1').resources.find(r => r.resourceId === file.resourceId)!;
      assert.deepEqual(resource.observedVersion, observed, `${label}: resource version follows the bytes read`);
      assert.equal(resource.contentVersion, observed.sha256, label);
      assert.equal(f.relations().find(r => r.relationId === linkRel.relationId)!.stale, stale, `${label}: link stale iff a read differed from the bound version`);
      if (changed) assert.equal(resource.observedEvidence, 'execution', label);
    }
    assert.ok(runs.flatMap(r => f.graph.fileReads(r)).every(r => history.includes(r.read.sha256)), at);
    const runId = f.run('p1');
    // An uploaded file is archived bytes: its version is the hash of exactly those bytes, and a differing read is an integrity failure.
    const upload = f.endpoint('upload', rng), resource = f.current(upload.resourceId);
    assert.equal(resource.observedVersion!.sha256, bytesHash(Buffer.from(upload.secret)), at);
    const wrong = sha(`tampered-${seed}`);
    assert.throws(() => f.graph.recordFileRead(runId, upload.resourceId, { ...resource.observedVersion!, sha256: wrong }), denied('resource_content_mismatch'), at);
    assert.equal(f.graph.fileReads(runId).filter(r => r.resourceId === upload.resourceId).length, 0, at);
  }
});
/** Minimal Router exposing one Rhino document and the audited `open_document` file operation. */
class OpenDocumentRouter implements RouterPort {
  status = async () => ({ State: 'Ready' });
  listInstances = async () => [{ HostInstanceId: connectorHost, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: connectorDocument, DisplayName: 'Site' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }, { Name: 'AiMo.Grasshopper', State: 'NotAdvertised' }] }];
  describeCapabilities = async () => ({ CatalogHash: 'router-only', Operations: [] });
  execute = async () => ({ ...connectorSuccess(), Payload: { CatalogHash: 'observed', Operations: [{ Name: 'open_document', Version: '1.0.0', Scope: 'RhinoDocument', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { Path: { type: 'string' } }, required: ['Path'] }), ResultSchema: '{"type":"object"}' }] } });
  sequence = async () => ({ Ok: true });
  compose = async () => ({ Ok: true });
  getRun = async () => ({});
  cancelRun = async () => 'CancelAccepted';
}

test('W10: at dispatch the executing side hashes the bytes it hands to the host; the record equals those bytes and a different hash becomes a new version with stale links (property; dispatch part, 8.6)', async t => {
  for (const seed of SEEDS.slice(0, 3)) {
    const rng = random(seed), at = `seed ${seed}`;
    const directory = mkdtempSync(join(tmpdir(), 'aimo-w10-dispatch-')), file = join(directory, 'site.3dm');
    const service = serviceAt(directory, { history: () => [], open: async () => { throw new Error('W10 opens no model'); } }, true);
    t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
    const project = service.createProject(sessionActor, 'W10');
    const pairing = service.devices.pairing(sessionActor.principalId, 'Studio');
    const deviceId = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: `studio-${seed}`, connectorInstanceId: uuid(rng), connectorVersion: 'test' }).deviceId;
    const hosts: DesignHostObservations = { deviceOnline: () => true, document: () => ({ observed: false }) };
    const graph = new DesignResourceGraph(service.store, (a, p) => { service.project(a, p); }, service.artifacts, hosts);
    const actions = new CanvasDocumentActions(service);
    // The Connector side: a real adapter that only binds paths its own host discovery reported.
    const ledger = new DocumentPathLedger(); ledger.observe([file]);
    const adapter = new RouterAdapter(deviceId, new OpenDocumentRouter(), new FakeArtifacts(), ledger);
    let bytes = `site-${rng.hex(24)}`; writeFileSync(file, bytes);
    const resource = graph.create(sessionActor, project.projectId, 'file', 'Site', undefined, undefined, { location: { deviceId, path: file } });
    const neighbour = graph.create(sessionActor, project.projectId, 'task', 'Study', undefined, undefined, { runId: (() => { const runId = `w10-${seed}`; service.store.put('run', runId, { projectId: project.projectId, principalId: sessionActor.principalId, run: { runId, outcome: 'succeeded', artifactRefs: [] } }); return runId; })() });
    const source: TargetAddress = { kind: 'host_selector', deviceId, hostInstanceId: connectorHost, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: connectorDocument };
    let opened = 0, documentId = uuid(rng);
    t.mock.method(service.devices, 'supportsDevicePathInput', () => true);
    t.mock.method(service.devices, 'discover', async () => ({
      targets: { deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [source, ...(opened ? [{ ...source, documentId }] : [])].map(target => ({ target, availability: 'Ready', displayName: 'Document', observation: { state: 'available', observedAt: new Date().toISOString() } })) },
      capabilities: { deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: [], supportsHostContinuation: false, operations: [{ name: 'open_document', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { Path: { type: 'string' } }, required: ['Path'], additionalProperties: false }, fileParameterPointers: ['/Path'], description: 'open', mutability: 'mutating' }] },
    }));
    const pending = new Map<string, Promise<void>>();
    t.mock.method(service.devices, 'submit', (execution: import('../src/records.js').ExecutionRecord) => {
      // Like the real gateway, the dispatch intent is persisted synchronously, so the action never submits twice.
      const intent = service.store.require<import('../src/records.js').ExecutionRecord>('execution', execution.submit.executionId);
      if (intent.sent) throw new Error(`${at}: execution ${execution.submit.executionId} submitted twice`);
      intent.sent = true; service.store.put('execution', execution.submit.executionId, intent);
      opened++;
      pending.set(execution.submit.executionId, (async () => {
        const prepared = await adapter.prepare(execution.submit, uuid(rng));
        assert.equal((prepared.request.parameters as { Path: string }).Path, file, `${at}: the host receives the reported path`);
        const reads = await stableDeviceFileReads(prepared.deviceFileReads);
        const payload = Buffer.from(JSON.stringify({ DocumentId: documentId, DocumentName: 'site', DocumentPath: file, Modified: false }));
        const ref = { artifactId: uuid(rng), version: 1 };
        durableWrite(service.artifacts.path(ref), payload, true);
        service.store.put('artifact', ref.artifactId + ':1', { ...ref, projectId: execution.submit.projectId, name: 'result.json', mediaType: 'application/json', kind: 'json', size: payload.length, contentHash: bytesHash(payload), availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], sourceRunId: execution.submit.runId, sourceExecutionId: execution.submit.executionId, createdAt: new Date().toISOString() } satisfies Artifact);
        const result = { sourceEvidence: 'router_response' as const, snapshot: { executionId: execution.submit.executionId, revision: 1, dispatchState: 'terminal' as const, cancelState: 'none' as const, outcome: 'succeeded' as const, resultCompleteness: 'complete' as const, targetObservation: { state: 'available' as const, observedAt: new Date().toISOString() }, artifactRefs: [ref] }, report: { success: true, status: 'succeeded' as const, code: '', summary: 'Opened.', compilation: { phase: 'None' as const, succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: ref }, ...(reads.length ? { deviceFileReads: reads } : {}) };
        (service as unknown as { validateExecutionResult(execution: unknown, result: unknown): void }).validateExecutionResult(execution, result);
        const saved = service.store.require<import('../src/records.js').ExecutionRecord>('execution', execution.submit.executionId);
        saved.sent = true; saved.snapshot = result.snapshot; saved.result = result; service.store.put('execution', execution.submit.executionId, saved);
      })());
    });
    t.mock.method(service.devices, 'wait', async (executionId: string) => { await pending.get(executionId); return service.store.require<import('../src/records.js').ExecutionRecord>('execution', executionId).result!; });
    // The first open establishes the version; the intent link is bound to it.
    const first = await actions.execute(sessionActor, project.projectId, { clientRequestId: `open-${seed}-0`, action: 'open', target: source, resourceId: resource.resourceId });
    assert.equal(first.fileRead?.read.sha256, sha(bytes), `${at}: the record is the hash of the bytes on disk`);
    const link = graph.relate(sessionActor, project.projectId, { relationId: `w10-link-${seed}`, kind: 'references', sourceResourceId: resource.resourceId, targetResourceId: neighbour.resourceId, purpose: rng.pick(['input_data', 'constraint', 'iterated_from'] as const), provenance: 'user' });
    const bound = sha(bytes);
    let previous = bound, stale = false;
    for (let step = 1; step <= 6; step++) {
      const label = `${at} step ${step}`;
      if (rng.chance(.5)) { bytes = `site-${rng.hex(24)}-edit-${step}`; writeFileSync(file, bytes); }
      documentId = uuid(rng);
      const receipt = await actions.execute(sessionActor, project.projectId, { clientRequestId: `open-${seed}-${step}`, action: 'open', target: source, resourceId: resource.resourceId });
      assert.equal(receipt.fileRead?.read.sha256, sha(bytes), `${label}: recorded hash equals the bytes actually read`);
      assert.equal(receipt.fileRead?.read.size, Buffer.byteLength(bytes), label);
      assert.equal(receipt.fileRead?.changed, sha(bytes) !== previous, `${label}: changed iff the hash differs from the observed version`);
      previous = sha(bytes); stale ||= previous !== bound;
      const listed = graph.list(sessionActor, project.projectId);
      assert.equal(listed.resources.find(value => value.resourceId === resource.resourceId)!.observedVersion?.sha256, previous, `${label}: the resource version follows the bytes read`);
      assert.equal(listed.relations.find(value => value.relationId === link.relationId)!.stale, stale, `${label}: the link is stale iff a read differed from its bound version`);
    }
  }
});

// ---- W11 -------------------------------------------------------------------------------------------------------

test('W11: dialogue dock, parameter card, direct submission and retries share contract validation and persistence and give the model the same context verbatim (property)', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-w11-')), factory = new ManagedPiFactory();
  let service = serviceAt(directory, factory, true);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  // Device discovery is out of scope for this property: accept any well-formed target so the parameter card path reaches acceptance.
  const allowTargets = () => { (service as unknown as { validateTarget: () => void }).validateTarget = () => {}; service.services.validateTarget = () => {}; };
  allowTargets();
  const actor = sessionActor;
  const card = (ref: ArtifactRef): BoardCard => ({ cardId: `card-${ref.artifactId}`, artifactRef: ref, pageId: 'page-1', position: { x: 0, y: 0 }, width: 300, height: 200, rotation: 0 });
  const changes = (area: CanvasTaskArea): CanvasTaskAreaUpdate => { const { areaId: _a, projectId: _p, boardId: _b, revision, boardRevision, createdAt: _c, updatedAt: _u, ...fields } = area; return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision }; };
  const terminal = (runId: string) => eventually(() => service.getRun(actor, runId).run.phase === 'terminal', `run ${runId} settles`, 15000);
  const promptOf = (runId: string) => factory.prompts[factory.contexts.findIndex(c => c.runId === runId)];
  for (const seed of SEEDS.slice(0, 3)) {
    const rng = random(seed), at = `seed ${seed}`;
    const project = service.createProject(actor, `W11 ${seed}`), projectId = project.projectId;
    // Managed artifacts name the run that produced them; an earlier plain task of this project plays that role.
    const origin = service.submit(actor, service.createConversation(actor, projectId, { title: 'origin' }).conversationId, { clientRequestId: `origin-${seed}`, intent: 'Prepare inputs', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }).runId;
    await terminal(origin);
    const graph = new DesignResourceGraph(service.store, (a, p) => service.project(a, p), service.artifacts);
    const cards = Array.from({ length: 4 + rng.int(3) }, (_, i) => {
      const ref = service.artifacts.createManaged(projectId, origin, `c${i}.json`, `content ${i}`, 'json', 'application/json');
      return rng.chance(.5) ? graph.create(actor, projectId, 'artifact', `Card ${i}`, undefined, ref) : graph.create(actor, projectId, 'file', `Card ${i}`, undefined, undefined, { location: { upload: ref } });
    });
    for (let i = 0, n = 3 + rng.int(5); i < n; i++) { const [a, b] = rng.shuffle(cards); graph.relate(actor, projectId, { relationId: `w11-${seed}-${i}`, kind: 'references', sourceResourceId: a!.resourceId, targetResourceId: b!.resourceId, purpose: rng.pick(PURPOSES), provenance: 'user', note: `why ${i}` }); }
    const inputResourceIds = rng.shuffle(cards).slice(0, 1 + rng.int(2)).map(r => r.resourceId);
    const reference = service.artifacts.createManaged(projectId, origin, 'sheet.json', 'sheet', 'json', 'application/json');
    const program = publishParameterProgram(service.artifacts, projectId, origin, { title: 'Tower height', template: 'var height = {{aimo:height}};', lane: 'CSharpCode', parameters: [{ name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 50, step: .5, unit: 'm' }] });
    const refs = [reference, program.programRef];
    const expected = canonicalJson(graph.relationContext(actor, projectId, { inputResourceIds, inputArtifactRefs: refs, selectionRefs: [] }));
    const target: TargetAddress = { kind: 'host_selector', deviceId: 'device-fixture', hostInstanceId: uuid(rng), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: uuid(rng), targetGeneration: 1 };
    const areas = new CanvasTaskAreas(service);
    const makeArea = (title: string) => {
      const area = areas.create(actor, projectId, { boardId: project.defaultBoardId, expectedBoardRevision: service.board(actor, project.defaultBoardId).revision, title, clientRequestId: `area-${title}-${seed}` });
      return areas.update(actor, area.areaId, { ...changes(area), draft: { intent: '', references: refs.map(card) } });
    };
    const dockArea = makeArea('dock'), cardArea = makeArea('card');
    const conversation = (title: string) => service.createConversation(actor, projectId, { title }).conversationId;
    const intent = (clientRequestId: string, text: string, extra: Partial<RunIntent> = {}): RunIntent => ({ clientRequestId, intent: text, boardId: project.defaultBoardId, expectedBoardRevision: service.board(actor, project.defaultBoardId).revision, inputArtifactRefs: rng.shuffle(refs), selectionRefs: [], annotations: [], inputResourceIds: rng.shuffle(inputResourceIds), ...extra });
    const action = (area: CanvasTaskArea, conversationId: string, value: RunIntent): CanvasVisualAction => ({ clientRequestId: value.clientRequestId, expectedAreaRevision: areas.read(actor, area.areaId).revision, expectedWorkingSetRevision: service.getWorkingSet(actor, conversationId).revision, conversationId, intent: value });
    // Each path returns its run and a retry that resends exactly the same request.
    const paths: Record<string, (value: RunIntent) => { runId: string; retry: () => string }> = {
      dock: value => { const sent = action(dockArea, dockConversation, value); return { runId: areas.submit(actor, dockArea.areaId, sent).receipt.runId, retry: () => areas.submit(actor, dockArea.areaId, sent).receipt.runId }; },
      card: value => { const sent = action(cardArea, cardConversation, { ...value, selectedTarget: target, programArtifactRef: program.programRef, preference: 'csharp' }); return { runId: areas.submit(actor, cardArea.areaId, sent).receipt.runId, retry: () => areas.submit(actor, cardArea.areaId, sent).receipt.runId }; },
      direct: value => ({ runId: service.submit(actor, directConversation, value).runId, retry: () => service.submit(actor, directConversation, value).runId }),
    };
    const dockConversation = conversation('dock'), cardConversation = conversation('card'), directConversation = conversation('direct');
    // The same contract checks refuse the same bad input on every path, without persisting a run.
    const trashed = graph.create(actor, projectId, 'artifact', 'Trashed', undefined, service.artifacts.createManaged(projectId, origin, 't.json', 't', 'json', 'application/json'));
    graph.mutate(actor, trashed.resourceId, { clientRequestId: `trash-${seed}`, expectedRevision: 0, action: 'trash' });
    const foreign = service.createProject(actor, `Foreign ${seed}`);
    const foreignCard = graph.create(actor, foreign.projectId, 'artifact', 'Foreign', undefined, service.artifacts.createManaged(foreign.projectId, origin, 'f.json', 'f', 'json', 'application/json'));
    for (const [name, submit] of Object.entries(paths)) {
      const runs = service.store.all('run').length;
      assert.throws(() => submit(intent(`bad-ctx-${name}-${seed}`, 'Forged', { relationContext: JSON.parse(expected) })), denied('relation_context_server_only'), `${at} ${name}`);
      assert.throws(() => submit(intent(`bad-trash-${name}-${seed}`, 'Trashed', { inputResourceIds: [trashed.resourceId] })), denied('resource_trashed'), `${at} ${name}`);
      assert.throws(() => submit(intent(`bad-foreign-${name}-${seed}`, 'Foreign', { inputResourceIds: [foreignCard.resourceId] })), denied('resource_forbidden'), `${at} ${name}`);
      assert.equal(service.store.all('run').length, runs, `${at} ${name}: refusals persist nothing`);
    }
    // Accepted submissions on every path freeze the same server-computed context.
    const accepted: Array<{ name: string; runId: string; retry: () => string }> = [];
    for (const name of rng.shuffle(Object.keys(paths))) {
      const { runId, retry } = paths[name]!(intent(`ok-${name}-${seed}`, `Revise the facade via ${name}`));
      accepted.push({ name, runId, retry });
      assert.equal(canonicalJson(service.getRun(actor, runId).run.frozenInput.relationContext), expected, `${at} ${name}: frozen context`);
      assert.equal(canonicalJson(service.store.require<RunRecord>('run', runId).run.frozenInput.relationContext), expected, `${at} ${name}: persisted context`);
      await terminal(runId);
    }
    // Later link edits do not reach accepted runs; retries of the same request return the same frozen run.
    const edit = service.store.all<ProjectGraphRelation>('design_graph_relation').find(r => r.projectId === projectId && r.purpose)!;
    graph.remove(actor, projectId, edit.relationId, edit.revision);
    for (const { name, runId, retry } of accepted) {
      assert.equal(retry(), runId, `${at} ${name}: retry reuses the accepted run`);
      assert.equal(canonicalJson(service.getRun(actor, runId).run.frozenInput.relationContext), expected, `${at} ${name}: retry keeps the frozen context`);
    }
    // Model-driven paths receive the frozen context verbatim; the parameter card runs its program without a model turn.
    for (const { name, runId } of accepted) {
      const prompt = promptOf(runId), frozen = service.getRun(actor, runId).run.frozenInput;
      if (name === 'card') { assert.equal(prompt, undefined, `${at}: parameter card does not prompt the model`); continue; }
      assert.equal(prompt, frozenIntentPrompt(frozen), `${at} ${name}: prompt is the frozen intent`);
      // A context without links adds nothing to the prompt; otherwise its canonical bytes are appended verbatim.
      if ((JSON.parse(expected) as DesignRelationContext).links.length) assert.ok(prompt!.endsWith('\n' + expected), `${at} ${name}: prompt ends with the canonical context bytes`);
      else assert.equal(prompt, frozen.intent, `${at} ${name}: no links, no context text`);
    }
  }
  // Restart replay: the persisted frozen inputs and their prompts are byte-identical after reopening the service.
  const before = service.store.all<RunRecord>('run').map(r => [r.run.runId, canonicalJson(r.run.frozenInput), frozenIntentPrompt(r.run.frozenInput)]);
  await service.close(); service = serviceAt(directory, factory); allowTargets();
  const after = service.store.all<RunRecord>('run').map(r => [r.run.runId, canonicalJson(r.run.frozenInput), frozenIntentPrompt(r.run.frozenInput)]);
  assert.deepEqual(after, before);
});
