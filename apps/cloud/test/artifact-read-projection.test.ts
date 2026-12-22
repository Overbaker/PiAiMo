// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import type { ArtifactContextPort } from '../src/artifact-context.js';
import { readArtifactBatch, readBoundedArtifactText } from '../src/artifact-read-projection.js';

function fixture() {
  const sources = [123955, 193172].map((size, index) => {
    const body = { units: 'mm', module: index ? 'storefront' : 'upper', objects: Array.from({ length: 120 }, (_, i) => ({ id: i, points: 'x'.repeat(300) })), padding: '' };
    body.padding = 'x'.repeat(size - Buffer.byteLength(JSON.stringify(body)));
    const text = JSON.stringify(body);
    return { artifact: { artifactId: `report-${index}`, version: 1, kind: 'json', mediaType: 'application/json', size: Buffer.byteLength(text), contentHash: `hash-${index}` } as Artifact, data: Buffer.from(text) };
  });
  const reads: string[] = []; let denied: string | undefined;
  const source = (ref: ArtifactRef) => sources.find(s => s.artifact.artifactId === ref.artifactId)!;
  const port: ArtifactContextPort = { authorize: ref => { if (ref.artifactId === denied) throw new Error('denied'); }, artifact: ref => source(ref).artifact,
    bytes: ref => { reads.push(ref.artifactId); return source(ref).data; }, execution: () => undefined };
  return { sources, port, reads, deny: (ref: ArtifactRef) => { denied = ref.artifactId; }, refs: sources.map(s => ({ artifactId: s.artifact.artifactId, version: 1 })) };
}

test('two huge zero-cache-shaped reports cannot enter worker context whole; batch preserves omissions and exact field selection', () => {
  const f = fixture();
  const result = readArtifactBatch(f.port, f.refs.map(artifactRef => ({ artifactRef })));
  assert.ok(Buffer.byteLength(result.text!) <= 32768);
  const batch = JSON.parse(result.text!);
  assert.equal(batch.results.length, 2);
  for (const item of batch.results) {
    assert.equal(item.projection.complete, false);
    assert.ok(item.projection.items.some((value: any) => value.pointer === '/objects' && value.omitted));
    assert.ok(item.projection.items.some((value: any) => value.pointer === '/padding' && value.omitted));
  }
  const selected = JSON.parse(readBoundedArtifactText(f.port, f.sources[0]!.artifact, { slices: [{ pointer: '/units' }, { pointer: '/module' }, { pointer: '/objects', limit: 2 }] }).text!);
  assert.equal(selected.slices[0].text, 'mm');
  assert.equal(selected.slices[1].text, 'upper');
  assert.equal(selected.slices[2].nextOffset, 2);
  assert.equal(selected.complete, false);
  assert.match(selected.notice, /other fields are omitted/);
  const next = JSON.parse(readBoundedArtifactText(f.port, f.sources[0]!.artifact, { slice: { pointer: '/objects', offset: 2, limit: 2 } }).text!);
  assert.equal(next.items[0].value.id, 2);
  assert.equal(next.nextOffset, 4);
  assert.ok(Buffer.byteLength(readBoundedArtifactText(f.port, f.sources[0]!.artifact).text!) <= 32768);
});

test('authorization denial in later batch source happens before any source bytes are loaded', () => {
  const f = fixture(); f.deny(f.refs[1]!);
  assert.throws(() => readArtifactBatch(f.port, f.refs.map(artifactRef => ({ artifactRef }))), /denied/);
  assert.deepEqual(f.reads, []);
  assert.throws(() => readBoundedArtifactText(f.port, f.sources[1]!.artifact, { slice: { pointer: '/units' } }), /denied/);
});

test('eight independent selections share aggregate bytes, and conflicting or unbounded requests reject', () => {
  const f = fixture();
  const result = readArtifactBatch(f.port, Array.from({ length: 8 }, () => ({ artifactRef: f.refs[0]!, slice: { pointer: '/objects', limit: 64 } })));
  assert.ok(Buffer.byteLength(result.text!) <= 32768);
  assert.equal(JSON.parse(result.text!).results.length, 8);
  assert.throws(() => readArtifactBatch(f.port, Array.from({ length: 9 }, () => ({ artifactRef: f.refs[0]! }))));
  assert.throws(() => readBoundedArtifactText(f.port, f.sources[0]!.artifact, { slice: { pointer: '' }, slices: [{ pointer: '' }] }));
});

test('one non-text member is marked unreadable individually instead of failing the whole batch', () => {
  // 🔴 L5: an image/png member made readArtifactBatch throw for every member.
  const art = (id: string, mediaType: string, kind: string) => ({ artifactId: id, version: 1, name: id, kind, mediaType, size: 7, contentHash: 'h' } as Artifact);
  const members: Record<string, Artifact> = { j: art('j', 'application/json', 'json'), i: art('i', 'image/png', 'image'), t: art('t', 'text/plain', 'text') };
  const bodies: Record<string, Buffer> = { j: Buffer.from('{"a":1}'), i: Buffer.from([0x89, 0x50]), t: Buffer.from([0x66, 0xff]) };
  const port: ArtifactContextPort = { authorize: () => {}, artifact: r => members[r.artifactId]!, bytes: r => bodies[r.artifactId]!, execution: () => undefined };
  const batch = JSON.parse(readArtifactBatch(port, ['j', 'i', 't'].map(artifactId => ({ artifactRef: { artifactId, version: 1 } }))).text!);
  assert.equal(batch.results.length, 3);
  assert.deepEqual(batch.results[0].projection.items, [{ pointer: '/a', value: 1 }]);
  assert.equal(batch.results[1].projection, undefined);
  assert.equal(batch.results[1].unreadable.reason, 'unsupported_media');
  assert.equal(batch.results[2].unreadable.reason, 'invalid_utf8');
});
