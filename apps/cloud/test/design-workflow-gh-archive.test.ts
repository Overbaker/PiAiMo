// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 3.2 (software part): archived GH definition facts from the offline reader sidecar are parsed strictly, keep
// Data Tree branch paths, report plugin requirements truthfully and never make a source-only module runnable.
// The sidecar here is a fake executable standing in for `AiMo.Compile.Service --gh-interface`; it is not GH_IO.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GhArchiveFactsReader, parseGhFacts, type GhDefinitionFacts } from '../src/design-workflows/gh-archive-reader.js';
import { ghInterfaceReport } from '../src/design-workflows/gh-interface.js';

const guid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const sha = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function facts(bytes: Uint8Array, format: 'gh' | 'ghx' = 'gh') {
  return {
    contentHash: sha(bytes), format, byteLength: bytes.length, objectCount: 4,
    parameters: [{ id: guid(1), name: 'Height', nickname: 'H', minimum: 0, maximum: 100, value: 12 }],
    ports: [{ id: guid(2), objectId: guid(3), direction: 'input', name: 'Curve', nickname: 'C', sources: [guid(1)] }, { id: guid(4), objectId: guid(3), direction: 'output', name: 'Brep', nickname: 'B', sources: [] }],
    trees: [{ ownerId: guid(2), branches: [{ path: [0, 0], items: [{ fields: [{ name: 'x', type: 'gh_double' }] }, { fields: [{ name: 'x', type: 'gh_double' }] }] }, { path: [0, 1], items: [{ fields: [{ name: 'x', type: 'gh_double' }] }] }, { path: [1], items: [] }] }],
    dependencies: { libraries: [{ id: guid(5), name: 'Kangaroo2', version: '2.5.3', assemblyFullName: 'KangarooSolver, Version=2.5.3.0' }, { id: guid(6), name: 'Legacy', version: '', assemblyFullName: 'Legacy' }], objectTypes: [{ componentId: guid(7), libraryId: guid(5) }, { componentId: guid(8), libraryId: null }], complete: false },
  };
}

test('3.2 reader output is copied strictly and bound to the exact bytes; multi-branch trees keep their paths', () => {
  const bytes = Buffer.from('binary gh archive bytes');
  const parsed = parseGhFacts(facts(bytes), bytes, 'gh');
  assert.deepEqual(parsed.trees[0]!.branches.map(branch => [branch.path, branch.items.length]), [[[0, 0], 2], [[0, 1], 1], [[1], 0]], 'Data Tree branches are never flattened');
  assert.equal(parsed.dependencies.complete, false);
  const reject = (change: (value: ReturnType<typeof facts>) => unknown) => { const value = facts(bytes); change(value); assert.throws(() => parseGhFacts(value, bytes, 'gh')); };
  reject(value => { value.contentHash = sha(Buffer.from('other')); });
  reject(value => { value.byteLength += 1; });
  reject(value => { (value as { format: string }).format = 'ghx'; });
  reject(value => { value.ports[0]!.direction = 'sideways'; });
  reject(value => { value.trees[0]!.branches[0]!.path = []; });
  reject(value => { value.trees[0]!.branches[0]!.path = [-1]; });
  reject(value => { value.parameters.push({ ...value.parameters[0]! }); });
  reject(value => { value.parameters[0]!.value = Number.NaN; });
  reject(value => { value.dependencies.objectTypes[0]!.libraryId = 'not-a-guid'; });
});

test('3.2 plugin requirements are visible per library: observed, missing, version unrecorded or unobserved', () => {
  const bytes = Buffer.from('binary gh archive bytes');
  const parsed: GhDefinitionFacts = parseGhFacts(facts(bytes), bytes, 'gh');
  const unobserved = ghInterfaceReport({ facts: parsed, reader: 'fake' });
  assert.deepEqual(unobserved.plugins.map(plugin => [plugin.name, plugin.status]), [['Kangaroo2', 'unobserved'], ['Legacy', 'version_unrecorded']], 'without a device context nothing is claimed observed');
  const context = (plugins: Array<{ name: string; version: string }>) => ({ environment: { runtime: 'rhino', runtimeVersion: '8', plugins } }) as never;
  assert.deepEqual(ghInterfaceReport({ facts: parsed, reader: 'fake' }, context([{ name: 'Kangaroo2', version: '2.5.3' }])).plugins.map(plugin => plugin.status), ['observed', 'version_unrecorded']);
  assert.deepEqual(ghInterfaceReport({ facts: parsed, reader: 'fake' }, context([{ name: 'Kangaroo2', version: '2.5.2' }])).plugins.map(plugin => plugin.status), ['missing', 'version_unrecorded'], 'another exact version is missing, not a substitute');
  const report = ghInterfaceReport({ facts: parsed, reader: 'fake' });
  assert.equal(report.objectTypesWithoutLibrary, 1); assert.equal(report.dependenciesComplete, false);
  assert.deepEqual(report.trees[0]!.branches, [{ path: [0, 0], itemCount: 2 }, { path: [0, 1], itemCount: 1 }, { path: [1], itemCount: 0 }]);
  assert.deepEqual(report.portCount, { input: 1, output: 1 });
  assert.deepEqual(ghInterfaceReport({ reason: 'gh_archive_reader_unavailable' }), { verified: false, reason: 'gh_archive_reader_unavailable', parameters: [], portCount: { input: 0, output: 0 }, trees: [], plugins: [], objectTypesWithoutLibrary: 0, dependenciesComplete: false });
});

test('3.2 the offline sidecar is operator-provisioned, strictly validated and cached only for completed reads', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-gh-reader-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const service = join(directory, 'AiMo.Compile.Service.dll'), calls = join(directory, 'calls.log'), dotnet = join(directory, 'fake-dotnet.mjs');
  writeFileSync(service, 'fake sidecar assembly');
  // Stand-in for `dotnet <service> --gh-interface --format <f>`: reads the archive on stdin, prints facts JSON.
  writeFileSync(dotnet, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [service, flag, formatFlag, format] = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, [service, flag, formatFlag, format].join(' ') + '\\n');
const bytes = readFileSync(0);
const text = bytes.toString('utf8');
if (text.startsWith('UNREADABLE')) process.exit(3);
if (text.startsWith('MALFORMED')) { process.stdout.write('{"not":"facts"}'); process.exit(0); }
const g = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';
process.stdout.write(JSON.stringify({ contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), format, byteLength: bytes.length, objectCount: 1, parameters: [], ports: [], trees: [{ ownerId: g(1), branches: [{ path: [0], items: [] }, { path: [1], items: [] }] }], dependencies: { libraries: [], objectTypes: [], complete: true } }));
`);
  chmodSync(dotnet, 0o755);
  assert.equal(GhArchiveFactsReader.resolve({ AIMO_GH_ARCHIVE_READER: 'relative/AiMo.Compile.Service.dll' }), undefined, 'a request or relative path never selects the reader');
  assert.equal(GhArchiveFactsReader.resolve({ AIMO_GH_ARCHIVE_READER: join(directory, 'absent.dll') }), undefined);
  assert.equal(GhArchiveFactsReader.resolve({}, join(directory, 'no-release')), undefined, 'no SOURCE.json: the reader is truthfully unavailable');
  const reader = GhArchiveFactsReader.resolve({ AIMO_GH_ARCHIVE_READER: service, AIMO_DOTNET: dotnet })!;
  assert.equal(reader.readerHash, sha(readFileSync(service)));
  const bytes = Buffer.from('real-looking gh bytes');
  const read = reader.read(bytes, 'gh');
  assert.deepEqual(read?.trees[0]!.branches.map(branch => branch.path), [[0], [1]]);
  assert.equal(reader.read(bytes, 'gh')?.contentHash, sha(bytes));
  const count = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0;
  assert.equal(count(), 1, 'a deterministic read is cached by content');
  assert.match(readFileSync(calls, 'utf8'), /--gh-interface --format gh/);
  assert.equal(reader.read(Buffer.from('UNREADABLE archive'), 'gh'), undefined);
  assert.equal(reader.read(Buffer.from('UNREADABLE archive'), 'gh'), undefined);
  assert.equal(count(), 2, 'a definite unreadable exit is cached');
  assert.equal(reader.read(Buffer.from('MALFORMED output'), 'gh'), undefined, 'unknown output shapes are rejected, never passed through');
  assert.equal(reader.read(Buffer.from('MALFORMED output'), 'gh'), undefined);
  assert.equal(count(), 4, 'a malformed read is not cached as a fact');
  assert.equal(reader.read(new Uint8Array(), 'gh'), undefined, 'empty input is never sent');
  assert.equal(count(), 4);
});
