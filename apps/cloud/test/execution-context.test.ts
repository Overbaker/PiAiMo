// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, ArtifactRef, ExecutionResult } from '@aimo/contracts';
import { projectExecutionContext } from '../src/execution-context.js';
import { readArtifactContext, type ArtifactContextPort } from '../src/artifact-context.js';
import { bytesHash } from '../src/store.js';

/** The projection now carries every readable output; tests that care about one read it by name. */
const packetOf = (summary: string, name?: string) => {
  const set = JSON.parse(summary);
  const entry = name ? set.artifacts.find((a: any) => a.name === name) : set.artifacts[0];
  return entry.packet;
};

const ref = { artifactId: 'data', version: 1 };
function fixture(value: unknown, override: Partial<Artifact> = {}) {
  const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
  const artifact = { ...ref, name: 'script-result.json', kind: 'json', mediaType: 'application/json', size: bytes.length, contentHash: bytesHash(bytes), sourceExecutionId: 'execution', ...override } as Artifact;
  let reads = 0; const authorized: string[] = [];
  const port: ArtifactContextPort = { authorize: r => { authorized.push(r.artifactId); }, artifact: () => artifact, bytes: () => { reads++; return bytes; }, execution: () => undefined };
  const result = { snapshot: { executionId: 'execution', artifactRefs: [ref], outcome: 'succeeded', resultCompleteness: 'complete' }, report: { dataArtifactRef: ref } } as ExecutionResult;
  return { port, artifact, result, reads: () => reads, authorized };
}

test('small execution result is immediately usable and retains its receipt and evidence', () => {
  const f = fixture({ resultType: 'string', result: 'panels=49; invalid=0', prints: ['done'], printsTruncated: false });
  const before = JSON.stringify(f.result), result = projectExecutionContext(f.port, f.result)!;
  assert.equal(result.status, 'complete'); assert.match(result.summary, /panels=49; invalid=0/);
  assert.equal(result.executionId, 'execution'); assert.deepEqual(result.evidenceRefs, [ref]);
  assert.equal(f.reads(), 1, 'projection and script truncation inspection share retained bytes');
  assert.equal(JSON.stringify(f.result), before, 'the authoritative receipt is unchanged');
});

test('a bounded section is carried whole instead of omitted', () => {
  // 🔴 Regression: the per-item cap was Math.min(2048, maxBytes/4) — the second term is dead
  // above an 8 KiB budget, so the cap never grew. A real investigate_scene receipt has
  // Selectors at 3206 bytes and Profiles at 2447; both were omitted even though the whole
  // artifact was 8165 bytes, so the model fetched what it had just been handed
  // (Web run 35d40596, 2026-09-16). Measured on that receipt: cap 2048 omits both and
  // inlines 3135 bytes; cap 4096 omits nothing and inlines 7722.
  const payload = {
    Identity: { RunId: 'r', OperationVersion: '1.0.0' },
    Coverage: Array.from({ length: 6 }, (_, i) => ({ Section: 'S' + i, Status: 'complete', Matched: 1, Returned: 1, Omitted: 0, CompleteWithinQuery: true })),
    Selectors: [{ Key: 'all', Matched: 8, Returned: 3, Objects: Array.from({ length: 3 }, (_, i) => ({ Id: 'id-' + i, pad: 'x'.repeat(800) })) }],
  };
  const section = Buffer.byteLength(JSON.stringify(payload.Selectors));
  assert.ok(section > 2048 && section < 4096, `the section must sit in the band the old cap omitted: ${section}`);
  const f = fixture(payload, { name: 'investigation.json' });
  const result = projectExecutionContext(f.port, f.result)!;
  const packet = packetOf(result.summary);
  assert.equal(packet.items.filter((item: any) => item.omitted).length, 0, 'a bounded section must arrive whole');
  assert.ok(packet.items.some((item: any) => item.pointer === '/Selectors' && !item.omitted));
});

test('every readable output is sent as a set, not fetched one at a time', () => {
  // 🔴 Regression: the projection used to inline a single artifact and leave the rest as refs,
  // so the model fetched them one per turn. Measured on the F1 run: executions produced 2 or 3
  // artifacts each (11 with 2, 5 with 3) and 10 of its 16 aimo_read_artifact calls were plain
  // data retrieval (e9fffc16, 2026-09-16). The bytes reach the prompt either way; only the
  // turns are optional.
  const first = { artifactId: 'a', version: 1 }, second = { artifactId: 'b', version: 1 };
  const bodies = new Map([
    ['a', Buffer.from(JSON.stringify({ resultType: 'string', result: 'panels=49', prints: ['done'], printsTruncated: false }))],
    ['b', Buffer.from(JSON.stringify({ coverage: 'complete', unresolved: [] }))],
  ]);
  const meta = (id: string, name: string) => ({ artifactId: id, version: 1, name, kind: 'json', mediaType: 'application/json', size: bodies.get(id)!.length, contentHash: bytesHash(bodies.get(id)!), sourceExecutionId: 'execution' } as Artifact);
  const reads: string[] = [];
  const port: ArtifactContextPort = { authorize: () => {}, artifact: r => meta(r.artifactId, r.artifactId === 'a' ? 'script-result.json' : 'coverage.json'), bytes: r => { reads.push(r.artifactId); return bodies.get(r.artifactId)!; }, execution: () => undefined };
  const result = projectExecutionContext(port, { snapshot: { executionId: 'execution', artifactRefs: [first, second], outcome: 'succeeded', resultCompleteness: 'complete' }, report: { dataArtifactRef: first } } as ExecutionResult)!;

  const set = JSON.parse(result.summary);
  assert.equal(set.projection, 'execution_outputs');
  assert.deepEqual(set.artifacts.map((a: any) => a.name), ['script-result.json', 'coverage.json'], 'report data first, then by name');
  assert.deepEqual(set.notRead, [], 'nothing readable is left for the model to fetch');
  assert.ok(set.artifacts.every((a: any) => a.complete));
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.prints, ['done'], 'prints still come from the script result inside the set');
});

test('retained prints reach the model without another artifact read', () => {
  const f = fixture({ resultType: 'string', result: 'ok', prints: ['layer=Default', 'count=8'], printsTruncated: false });
  const result = projectExecutionContext(f.port, f.result)!;
  assert.deepEqual(result.prints, ['layer=Default', 'count=8']);
  assert.equal(result.status, 'complete');
});

test('large retained result has exact nested pointers and can be read without another host execution', () => {
  const f = fixture({ result: '计数🙂'.repeat(20000), prints: [], printsTruncated: false });
  const result = projectExecutionContext(f.port, f.result)!;
  assert.equal(result.status, 'partial'); assert.ok(Buffer.byteLength(result.summary) <= 32 * 1024);
  const packet = packetOf(result.summary); assert.ok(packet.items.some((item: any) => item.pointer === '/result' && item.omitted));
  const first = JSON.parse(readArtifactContext(f.port, ref, undefined, { pointer: '/result', limit: 5 }).text!);
  assert.equal(first.text, '计数🙂计数'); assert.equal(first.nextOffset, 5); assert.equal(first.complete, false);
  const next = JSON.parse(readArtifactContext(f.port, ref, undefined, { pointer: '/result', offset: first.nextOffset, limit: 5 }).text!);
  assert.equal(next.text, '🙂计数🙂计'); assert.equal(next.offset, 5);
});

test('host-discarded prints are never presented as retrievable retained output', () => {
  const f = fixture({ result: true, prints: ['incomplete'], printsTruncated: true });
  const result = projectExecutionContext(f.port, f.result)!;
  assert.equal(result.status, 'source_output_lost'); assert.equal(result.continuation, null);
  assert.ok(result.warnings.some(warning => warning.includes('cannot be recovered')));
});

test('native file and oversized evidence do not enter model text', () => {
  const f = fixture('not a real native model', { name: 'result.3dm', kind: 'file', mediaType: 'application/octet-stream', size: 155000000 });
  const result = projectExecutionContext(f.port, f.result)!;
  assert.equal(result.status, 'metadata_only'); assert.equal(result.nativeFile!.size, 155000000); assert.equal(f.reads(), 0);
  const slice = readArtifactContext(f.port, ref, undefined, { pointer: '' });
  assert.match(slice.text!, /metadata/); assert.equal(f.reads(), 0);
  const huge = fixture({}, { size: 9 * 1024 * 1024 });
  assert.equal(projectExecutionContext(huge.port, huge.result)!.status, 'partial'); assert.equal(huge.reads(), 0);
});

test('authorization and output ownership are checked before reading any bytes', () => {
  const f = fixture({ result: 'private' });
  assert.throws(() => projectExecutionContext({ ...f.port, authorize: () => { throw new Error('revoked'); } }, f.result), /revoked/);
  assert.equal(f.reads(), 0);
  const foreign = fixture({}, { sourceExecutionId: 'other' });
  assert.throws(() => projectExecutionContext(foreign.port, foreign.result), /this execution/); assert.equal(foreign.reads(), 0);
  const hidden = { ...f.result, report: { ...f.result.report, dataArtifactRef: { artifactId: 'foreign', version: 1 } } } as ExecutionResult;
  assert.throws(() => projectExecutionContext(f.port, hidden), /not among/); assert.equal(f.reads(), 0);
});

test('slice supports escaped keys, rejects unknown pointers and bounds all response bytes', () => {
  const f = fixture({ 'a/b~c': Array.from({ length: 200 }, (_, i) => ({ id: i, detail: '中'.repeat(1500) })) });
  const part = readArtifactContext(f.port, ref, undefined, { pointer: '/a~1b~0c', limit: 4096 });
  const p = JSON.parse(part.text!); assert.equal(p.items.length, 64); assert.equal(p.nextOffset, 64);
  assert.ok(p.items.every((item: any) => item.omitted)); assert.ok(Buffer.byteLength(part.text!) <= 32768);
  assert.throws(() => readArtifactContext(f.port, ref, undefined, { pointer: '/missing' }), /does not exist/);
  assert.throws(() => readArtifactContext(f.port, ref, undefined, { pointer: '/a~2b' }), /pointer/);
  assert.throws(() => readArtifactContext(f.port, ref, undefined, { pointer: '', offset: -1 }), /pointer/);
  assert.throws(() => readArtifactContext(f.port, ref, { groups: [{ name: 'a' }] }, { pointer: '' }), /Choose/);
});

test('array pages and scalar/text slices do not fake full coverage', () => {
  const f = fixture([1, 2, 3, 4]);
  const part = JSON.parse(readArtifactContext(f.port, ref, undefined, { pointer: '', offset: 2, limit: 2 }).text!);
  assert.deepEqual(part.items.map((item: any) => item.value), [3, 4]); assert.equal(part.complete, false); assert.equal(part.nextOffset, null);
  const text = fixture('example code', { kind: 'code', name: 'script.cs', mediaType: 'text/plain' });
  assert.equal(JSON.parse(readArtifactContext(text.port, ref, undefined, { pointer: '', limit: 7 }).text!).text, 'example');
  assert.throws(() => readArtifactContext(text.port, ref, undefined, { pointer: '/x' }), /empty pointer/);
});

// --- Inline budget and per-output isolation (review findings M1-M4, L5) ---

type Source = { name: string; body: Buffer; mediaType?: string; kind?: string };
function outputs(sources: Source[]) {
  const arts = sources.map((s, i) => ({ artifact: { artifactId: `out-${i}`, version: 1, name: s.name, kind: s.kind ?? 'json', mediaType: s.mediaType ?? 'application/json', size: s.body.length, contentHash: bytesHash(s.body), sourceExecutionId: 'execution' } as Artifact, body: s.body }));
  const find = (r: ArtifactRef) => arts.find(a => a.artifact.artifactId === r.artifactId)!;
  const port: ArtifactContextPort = { authorize: () => {}, artifact: r => find(r).artifact, bytes: r => find(r).body, execution: () => undefined };
  const refs = arts.map(a => ({ artifactId: a.artifact.artifactId, version: 1 }));
  const result = { snapshot: { executionId: 'execution', artifactRefs: refs, outcome: 'succeeded', resultCompleteness: 'complete' }, report: { dataArtifactRef: refs[0] } } as unknown as ExecutionResult;
  return () => projectExecutionContext(port, result)!;
}
const jsonBody = (value: unknown) => Buffer.from(JSON.stringify(value));
/** The contract's own measure: the whole envelope, after JSON escaping, within 32 KiB. */
const envelopeBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

test('dense JSON is budgeted after escaping, so the projection never exceeds the contract', () => {
  // 🔴 M1: the budget was counted before escaping; "ab" costs 5 bytes raw and 7 escaped,
  // so a 24 KiB raw summary landed above the 32 KiB contract and the whole projection threw.
  const root: Record<string, string[]> = {};
  for (let k = 0; k < 4; k++) root['k' + k] = Array.from({ length: 1190 }, () => 'ab');
  const result = outputs([{ name: 'script-result.json', body: jsonBody(root) }])();
  assert.ok(envelopeBytes(result) <= 32768, `envelope ${envelopeBytes(result)} bytes`);
  assert.equal(JSON.parse(result.summary).artifacts.length, 1, 'the output is still projected');
});

test('an overlong print line is truncated with a marker instead of discarding the projection', () => {
  // 🔴 M2: one 600-char print line broke the 512 contract cap and lost everything.
  const result = outputs([{ name: 'script-result.json', body: jsonBody({ result: 'ok', prints: ['x'.repeat(600), 'short'], printsTruncated: false }) }])();
  assert.equal(result.prints.length, 2);
  assert.ok(Array.from(result.prints[0]!).length <= 512);
  assert.match(result.prints[0]!, /^x+.*truncated/);
  assert.equal(result.prints[1], 'short');
  assert.match(result.summary, /"pointer":"\/result"/);
  assert.ok(result.warnings.some(w => w.includes('/prints')), 'the shortening is stated, with where the full lines are');
  // Worst case: every line at the cap in 4-byte characters would be 64 KiB of prints alone.
  const loud = outputs([{ name: 'script-result.json', body: jsonBody({ result: 'ok', prints: Array.from({ length: 40 }, () => '🙂'.repeat(600)), printsTruncated: false }) }])();
  assert.ok(envelopeBytes(loud) <= 32768, `envelope ${envelopeBytes(loud)} bytes`);
  assert.ok(loud.prints.length > 0 && loud.prints.every(line => Array.from(line).length <= 512));
});

test('plain text outputs get a byte-sized inline allowance with a continuation offset', () => {
  // 🔴 M3: the inline call passed limit 32, so a text output arrived as 32 characters.
  const small = outputs([{ name: 'report.txt', kind: 'text', mediaType: 'text/plain', body: Buffer.from('y'.repeat(2000)) }])();
  const whole = packetOf(small.summary);
  assert.equal(whole.text.length, 2000); assert.equal(whole.nextOffset, null); assert.equal(small.status, 'complete');
  const large = outputs([{ name: 'report.txt', kind: 'text', mediaType: 'text/plain', body: Buffer.from('y'.repeat(100000)) }])();
  const part = packetOf(large.summary);
  assert.ok(part.text.length > 16000, `inlined ${part.text.length}`);
  assert.equal(part.nextOffset, part.text.length); assert.equal(large.status, 'partial');
  assert.ok(envelopeBytes(large) <= 32768);
});

test('an output that no longer fits is deferred to notRead without losing earlier projections', () => {
  // 🔴 M4: a second output landing on a small remaining share threw artifact_slice_budget
  // and discarded the first output's projection with it.
  for (let pad = 23000; pad < 24600; pad += 4) {
    const result = outputs([{ name: 'a.json', body: jsonBody({ p1: 'x'.repeat(12000), p2: 'x'.repeat(pad - 12000) }) }, { name: 'b.json', body: jsonBody({ q: 'x'.repeat(100) }) }])();
    const set = JSON.parse(result.summary);
    assert.equal(set.artifacts[0].name, 'a.json', `pad ${pad}`);
    assert.ok(set.artifacts.some((a: any) => a.name === 'b.json') || set.notRead.some((a: any) => a.name === 'b.json'), `pad ${pad}: b.json accounted for`);
    assert.ok(envelopeBytes(result) <= 32768);
  }
});

test('one unreadable output is marked individually and the rest stay projected', () => {
  // 🔴 L5: invalid UTF-8 in one text output threw a TypeError for the whole set.
  const result = outputs([
    { name: 'script-result.json', body: jsonBody({ result: 'ok', prints: ['done'] }) },
    { name: 'log.txt', kind: 'text', mediaType: 'text/plain', body: Buffer.from([0x66, 0xff, 0x66]) },
    { name: 'broken.json', body: Buffer.from('{"a":') },
  ])();
  const set = JSON.parse(result.summary);
  assert.deepEqual(set.artifacts.map((a: any) => a.name), ['script-result.json']);
  assert.deepEqual(set.unreadable.map((a: any) => [a.name, a.reason]).sort(), [['broken.json', 'invalid_json'], ['log.txt', 'invalid_utf8']]);
  assert.deepEqual(result.prints, ['done']);
  assert.equal(result.status, 'partial');
});
