// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import type { ServerResponse } from 'node:http';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import { readArtifactContext, type ArtifactContextPort } from '../src/artifact-context.js';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash, type Actor } from '../src/auth.js';
import { Store } from '../src/store.js';
const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', documentId: 'doc', targetGeneration: 1 };
const reference = (artifactId: string): ArtifactRef => ({ artifactId, version: 1 });
function artifact(id: string, value: unknown, overrides: Partial<Artifact> = {}): Artifact {
  return { ...reference(id), projectId: 'project', name: id + '.json', mediaType: 'application/json', kind: 'json', size: Buffer.byteLength(JSON.stringify(value)), contentHash: 'sha256:test', availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], createdAt: new Date().toISOString(), sourceExecutionId: id + '-exec', ...overrides } as Artifact;
}
function fixture(values: Record<string, unknown>, overrides: Record<string, Partial<Artifact>> = {}) {
  const reads: string[] = [], authorized: string[] = [], forbidden = new Set<string>();
  const executions = new Map<string, ReturnType<ArtifactContextPort['execution']>>();
  for (const id of Object.keys(values)) executions.set(id + '-exec', { submit: { target, operationOrCode: { kind: 'operation', name: 'query_objects', parameters: { Page: { Offset: 0, Limit: 100 } } } }, snapshot: { outcome: 'succeeded', resultCompleteness: 'complete' } });
  const port: ArtifactContextPort = {
    authorize: ref => { authorized.push(ref.artifactId); if (forbidden.has(ref.artifactId)) throw new Error('artifact_forbidden'); },
    artifact: ref => artifact(ref.artifactId, values[ref.artifactId], overrides[ref.artifactId]),
    bytes: ref => { reads.push(ref.artifactId); return Buffer.from(JSON.stringify(values[ref.artifactId])); },
    execution: id => executions.get(id),
  };
  return { port, reads, authorized, forbidden, executions };
}
const object = (id: string, layer: string) => ({ Id: id, Layer: layer, Name: '', ObjectType: 'Brep', BoundingBoxMin: { X: 0, Y: 0, Z: 0 }, BoundingBoxMax: { X: 1, Y: 2, Z: 3 }, UserStrings: { verbose: 'x'.repeat(4000) } });
const query = (objects: unknown[], total = objects.length) => ({ Objects: objects, TotalCount: total, Truncated: total > objects.length });
const groups = [{ name: 'upper panels', layers: ['facade::panels'] }, { name: 'storefronts', layers: ['base::storefronts'] }];

test('100.6 MB native model returns verified ledger metadata and authenticated retrieval without reading binary', () => {
  const f = fixture({ model: null }, { model: { name: 'delivery.3dm', mediaType: 'application/octet-stream', kind: 'file', size: 100625327, contentHash: 'sha256:0dbc88c11350a5de20958a11a8be715c937adc0880706ef72a982b2549e0f6f5' } });
  const result = JSON.parse(readArtifactContext(f.port, reference('model')).text!);
  assert.equal(result.projection, 'artifact_metadata'); assert.equal(result.size, 100625327);
  assert.equal(result.verification.executionOutcome, 'succeeded'); assert.equal(result.verification.contentsInspected, false);
  assert.equal(result.retrieval.path, '/api/v1/artifacts/model/download-ticket'); assert.equal(result.retrieval.requiresAuthorization, true);
  assert.deepEqual(f.reads, []); assert.deepEqual(f.authorized, ['model']);
});

test('native filename and missing historical ledger cannot be mistaken for readable code or proven validity', () => {
  const f = fixture({ model: null }, { model: { name: 'delivery.3dm', mediaType: 'text/plain', kind: 'code' } });
  f.executions.clear(); const result = JSON.parse(readArtifactContext(f.port, reference('model')).text!);
  assert.equal(result.verification.executionOutcome, 'unknown'); assert.deepEqual(f.reads, []);
});

test('scene packet combines document units with upper panels and storefront coverage from immutable sources', () => {
  const f = fixture({ summary: { Payload: { ModelUnits: 'Meters', LayerInfos: [{ FullPath: 'facade::panels', ObjectCount: 1 }, { FullPath: 'base::storefronts', ObjectCount: 1 }] } }, upper: { Reports: [{ Success: true, Payload: query([object('upper-id', 'facade::panels')]) }] }, base: query([object('base-id', 'base::storefronts')]) });
  const p = JSON.parse(readArtifactContext(f.port, reference('upper'), { groups, sourceRefs: [reference('summary'), reference('base')] }).text!);
  assert.deepEqual(p.groups.map((g: any) => g.status), ['observed', 'observed']);
  assert.equal(p.groups[0].objects[0].pointer, '/Reports/0/Payload/Objects/0');
  assert.equal(p.groups[1].objects[0].id, 'base-id'); assert.equal(p.sources[1].units, 'Meters');
  assert.deepEqual(p.sources[0].target, target); assert.equal(p.sources[0].targetBasis, 'source_execution_historical');
  assert.equal(p.layers.length, 2); assert.ok(!JSON.stringify(p).includes('verbose'));
  assert.ok(Buffer.byteLength(JSON.stringify(p)) < 32768);
});

test('truncated upper-only evidence explicitly lacks storefronts and units, with targeted next actions', () => {
  const f = fixture({ partial: query([object('upper-id', 'facade::panels')], 3930) });
  const p = JSON.parse(readArtifactContext(f.port, reference('partial'), { groups }).text!);
  assert.equal(p.sources[0].queries[0].completeWithinQuery, false); assert.equal(p.groups[1].status, 'missing');
  assert.deepEqual(p.groups[1].missingLayers, ['base::storefronts']);
  assert.ok(p.missing.some((m: any) => m.reason === 'query_coverage_incomplete'));
  assert.ok(p.missing.some((m: any) => m.reason === 'units_unknown'));
  assert.match(p.groups[1].next, /Query/);
});

test('object budget and unknown semantic groups never masquerade as complete scene coverage', () => {
  const f = fixture({ all: query([object('u1', 'facade::panels'), object('u2', 'facade::panels'), object('b1', 'base::storefronts')]) });
  const p = JSON.parse(readArtifactContext(f.port, reference('all'), { groups: [...groups, { name: 'unmapped back corner' }], maxObjects: 1 }).text!);
  assert.equal(p.groups[0].status, 'partial'); assert.equal(p.groups[0].omittedByBudget, 1);
  assert.equal(p.groups[1].omittedByBudget, 1); assert.equal(p.groups[2].status, 'missing');
  assert.match(p.groups[2].next, /exact observed/);
});

test('pagination tail and mixed target generations remain explicitly incomplete historical evidence', () => {
  const f = fixture({ upper: query([object('u1', 'facade::panels')]), base: query([object('b1', 'base::storefronts')]) });
  f.executions.set('upper-exec', { submit: { target, operationOrCode: { kind: 'operation', name: 'query_objects', parameters: { Page: { Offset: 100, Limit: 1 } } } } });
  f.executions.set('base-exec', { submit: { target: { ...target, targetGeneration: 2 }, operationOrCode: {} } });
  const p = JSON.parse(readArtifactContext(f.port, reference('upper'), { groups, sourceRefs: [reference('base')] }).text!);
  assert.equal(p.sources[0].queries[0].completeWithinQuery, false); assert.ok(p.missing.some((m: any) => m.reason === 'source_targets_differ'));
  assert.deepEqual(p.groups.map((g: any) => g.status), ['missing', 'missing']); assert.deepEqual(p.groups[0].objects, []);
});

test('every source is authorized before any content read, including metadata-only requests', () => {
  const f = fixture({ upper: query([]), forbidden: query([]) }); f.forbidden.add('forbidden');
  assert.throws(() => readArtifactContext(f.port, reference('upper'), { groups, sourceRefs: [reference('forbidden')] }), /artifact_forbidden/);
  assert.deepEqual(f.reads, []); assert.throws(() => readArtifactContext(f.port, reference('forbidden')), /artifact_forbidden/);
});

test('image and code retain normal contents; large JSON uses a bounded root projection', () => {
  const f = fixture({ image: 'image', code: 'code', large: {} }, { image: { mediaType: 'image/png', kind: 'image' }, code: { mediaType: 'text/plain', kind: 'code' }, large: { size: 300000 } });
  assert.ok(readArtifactContext(f.port, reference('image')).image);
  assert.equal(readArtifactContext(f.port, reference('code')).text, '"code"');
  assert.equal(JSON.parse(readArtifactContext(f.port, reference('large')).text!).projection, 'artifact_slice');
  assert.deepEqual(f.reads, ['image', 'code', 'large']);
});

test('invalid projection budgets and duplicate group names fail without content reads', () => {
  const f = fixture({ data: {} });
  assert.throws(() => readArtifactContext(f.port, reference('data'), { groups, maxObjects: 0 }), /maxObjects/);
  assert.throws(() => readArtifactContext(f.port, reference('data'), { groups: [groups[0]!, groups[0]!] }), /distinct/);
  assert.deepEqual(f.reads, []);
});

test('native 100.6 MB authorized download remains byte exact and revocation invalidates an issued ticket', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-native-projection-')), store = new Store(directory, true);
  try {
    const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]); auth.grant('owner', 'project');
    const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
    const artifacts = new Artifacts(store, auth, 'http://test', () => {});
    const bytes = Buffer.alloc(100625327); bytes.write('3D Geometry File Format fixture');
    const hash = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const a = artifact('native-file', null, { name: 'test.3dm', kind: 'file', mediaType: 'application/octet-stream', size: bytes.length, contentHash: hash });
    writeFileSync(artifacts.path(a), bytes); store.put('artifact', a.artifactId + ':1', a);
    const ticket = artifacts.ticket(actor, a); let downloaded = 0; const receivedHash = createHash('sha256');
    const sink = new Writable({ write(chunk, _encoding, done) { downloaded += chunk.length; receivedHash.update(chunk); done(); } }) as Writable & { writeHead(status: number, headers: Record<string, unknown>): void };
    sink.writeHead = (status, headers) => { assert.equal(status, 200); assert.equal(headers['Content-Length'], 100625327); };
    await artifacts.download(ticket.downloadUrl.split('/').at(-1)!, sink as unknown as ServerResponse);
    assert.equal(downloaded, 100625327); assert.equal('sha256:' + receivedHash.digest('hex'), hash);
    const forbidden: Actor = { ...actor, principalId: 'stranger' }; assert.throws(() => artifacts.ticket(forbidden, a), /Account is no longer configured/);
    // A valid ticket never bypasses current authorization: remove the durable grant after issuance.
    const grant = store.all<any>('membership').find(g => g.principalId === 'owner');
    assert.ok(grant);
    store.delete('membership', 'owner:project');
    await assert.rejects(artifacts.download(ticket.downloadUrl.split('/').at(-1)!, sink as unknown as ServerResponse), /Project access/);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('failed operation payloads and missing target generation never authorize merged evidence', () => {
  const f = fixture({ failed: { Success: false, Payload: query([object('bad', 'facade::panels')]) }, unknown: query([object('u1', 'facade::panels')]) });
  f.executions.set('unknown-exec', { submit: { target: { deviceId: 'device', documentId: 'doc' }, operationOrCode: {} } });
  const failed = JSON.parse(readArtifactContext(f.port, reference('failed'), { groups }).text!);
  assert.equal(failed.groups[0].status, 'missing'); assert.equal(failed.groups[0].matchedInSources, 0);
  const unknown = JSON.parse(readArtifactContext(f.port, reference('unknown'), { groups }).text!);
  assert.ok(unknown.missing.some((m: any) => m.reason === 'source_generation_unknown'));
  assert.equal(unknown.groups[0].status, 'missing'); assert.deepEqual(unknown.groups[0].objects, []);
});

test('packet byte ceiling removes details with an explicit omission count instead of silent truncation', () => {
  const objects = Array.from({ length: 64 }, (_, i) => ({ ...object('o'.repeat(230) + i, 'facade::panels'), Name: 'n'.repeat(256) }));
  const f = fixture({ data: query(objects) });
  const result = readArtifactContext(f.port, reference('data'), { groups: [groups[0]!], maxObjects: 64 });
  assert.ok(Buffer.byteLength(result.text!) <= 32768);
  const p = JSON.parse(result.text!);
  assert.ok(p.groups[0].omittedByBudget > 0); assert.equal(p.groups[0].status, 'partial');
  assert.equal(p.groups[0].objects.length + p.groups[0].omittedByBudget, 64);
});

test('parent defaults and multiple-field reads share worker bounds without changing native/image/scene paths', () => {
  const f = fixture({ report: { units: 'mm', objects: Array.from({ length: 200 }, (_, i) => ({ id: i, detail: 'x'.repeat(1500) })) }, image: 'png', native: null }, { image: { mediaType: 'image/png', kind: 'image', name: 'preview.png' }, native: { mediaType: 'application/octet-stream', kind: 'file', name: 'model.3dm', size: 100625327 } });
  const raw = readArtifactContext(f.port, reference('report'));
  assert.ok(Buffer.byteLength(raw.text!) <= 32768);
  assert.equal(JSON.parse(raw.text!).projection, 'artifact_slice');
  assert.ok(JSON.parse(raw.text!).items.find((v: any) => v.pointer === '/objects').omitted);
  const selected = JSON.parse(readArtifactContext(f.port, reference('report'), undefined, undefined, [{ pointer: '/units' }, { pointer: '/objects', limit: 2 }]).text!);
  assert.equal(selected.slices[0].text, 'mm'); assert.equal(selected.slices[1].nextOffset, 2);
  assert.equal(selected.complete, false);
  assert.throws(() => readArtifactContext(f.port, reference('report'), { groups }, undefined, [{ pointer: '' }]));
  assert.throws(() => readArtifactContext(f.port, reference('report'), undefined, { pointer: '' }, [{ pointer: '' }]));
  assert.equal(readArtifactContext(f.port, reference('image')).image?.mimeType, 'image/png');
  assert.equal(JSON.parse(readArtifactContext(f.port, reference('native'), undefined, undefined, [{ pointer: '' }]).text!).projection, 'artifact_metadata');
  f.forbidden.add('report');
  assert.throws(() => readArtifactContext(f.port, reference('report'), undefined, undefined, [{ pointer: '/units' }]), /artifact_forbidden/);
});
