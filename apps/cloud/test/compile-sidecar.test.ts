// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompileSidecar } from '../src/subagents/compile-sidecar.js';
import { assertSchema, schemas } from '@aimo/contracts';

/**
 * A stand-in sidecar that speaks the same JsonlPeer frames as the real one, so these cases can
 * exercise the degradation paths (timeout, restart, crash, missing binary) without a .NET runtime.
 */
function fakeSidecar(directory: string, body: string): { service: string; references: string } {
  const service = join(directory, 'fake-sidecar.mjs');
  writeFileSync(service, `
    let buffer = '';
    const reply = frame => process.stdout.write(JSON.stringify(frame) + '\\n');
    process.stdin.on('data', chunk => {
      buffer += chunk;
      for (let index = buffer.indexOf('\\n'); index >= 0; index = buffer.indexOf('\\n')) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        if (!line) continue;
        const frame = JSON.parse(line);
        if (frame.type !== 'request') continue;
        ${body}
      }
    });
  `);
  const references = join(directory, 'references');
  mkdirSync(references, { recursive: true });
  return { service, references };
}
const answer = (result: string) => `
  if (frame.method === 'ping') { reply({ version: 1, type: 'response', id: frame.id, result: { ready: true, references: { 'RhinoCommon.dll': '8.0' }, rssMb: 200 } }); continue; }
  if (frame.method === 'compile') { reply({ version: 1, type: 'response', id: frame.id, result: ${result} }); continue; }
`;

function sidecarOf(t: { after(fn: () => void): void }, body: string, options: Partial<{ deadlineMs: number }> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-sidecar-'));
  const { service, references } = fakeSidecar(directory, body);
  const sidecar = new CompileSidecar({ service, references, dotnet: process.execPath, deadlineMs: options.deadlineMs ?? 1000 });
  t.after(() => { sidecar.close(); rmSync(directory, { recursive: true, force: true }); });
  return { sidecar, directory };
}

test('a compiled verdict and its diagnostics survive the wire', async t => {
  const { sidecar } = sidecarOf(t, answer(`{ validation: 'errors', diagnostics: [{ line: 5, column: 12, code: 'CS1061', message: 'no definition for HealNakedEdges', severity: 'error' }], references: { 'RhinoCommon.dll': '8.0' } }`));
  const result = await sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(result.validation, 'errors');
  assert.deepEqual(result.diagnostics, [{ line: 5, column: 12, code: 'CS1061', message: 'no definition for HealNakedEdges', severity: 'error' }]);
  assert.equal(result.hostVersion, 'unknown');
});

test('GH routing codes and the 64-character diagnostic boundary survive sidecar normalization and the contract', async t => {
  const codes = ['gh_types_in_rhino_lane', 'x'.repeat(64), 'y'.repeat(65)];
  const { sidecar } = sidecarOf(t, answer(JSON.stringify({ validation: 'errors', diagnostics: codes.map(code => ({ line: 1, column: 1, code, message: 'diagnostic', severity: 'error' })), references: {} })));
  const result = await sidecar.compile('class C {}', 'CSharpCode');
  assert.deepEqual(result.diagnostics.map(d => d.code), [codes[0], codes[1], 'y'.repeat(64)]);
  assertSchema(schemas.CandidateValidation, result);
});

test('real candidate sidecar preserves the exact GH routing code through Cloud', { skip: !process.env.AIMO_TEST_COMPILE_SERVICE }, async t => {
  const sidecar = new CompileSidecar({ service: process.env.AIMO_TEST_COMPILE_SERVICE!, references: process.env.AIMO_TEST_COMPILE_REFERENCES!, deadlineMs: 30_000 });
  t.after(() => sidecar.close());
  const result = await sidecar.compile('public static class C { public static object F() => Grasshopper.Instances.ActiveCanvas; }', 'CSharpCode');
  assert.equal(result.validation, 'errors');
  assert.equal(result.diagnostics.filter(d => d.severity === 'error').length, 1);
  assert.equal(result.diagnostics[0]?.code, 'gh_types_in_rhino_lane');
  assertSchema(schemas.CandidateValidation, result);
});

test('GhCode is only sent to a service that advertises the lane, and the lane travels with the source', async t => {
  const echo = `if (frame.method === 'compile') { reply({ version: 1, type: 'response', id: frame.id, result: { validation: 'errors', diagnostics: [{ line: 1, column: 1, code: frame.params.lane, message: 'lane', severity: 'error' }], references: {} } }); continue; }`;
  const { sidecar: old } = sidecarOf(t, answer(`{ validation: 'compiled', diagnostics: [], references: {} }`));
  const refused = await old.compile('class C {}', 'GhCode');
  assert.equal(refused.validation, 'not_run');
  assert.equal(refused.reason, 'lane_not_supported:GhCode', 'an older service would check GhCode against Rhino references');
  const { sidecar: current } = sidecarOf(t, `
    if (frame.method === 'ping') { reply({ version: 1, type: 'response', id: frame.id, result: { ready: true, lanes: ['CSharpCode', 'GhCode'], references: {}, rssMb: 1 } }); continue; }
    ${echo}
  `);
  const checked = await current.compile('class C {}', 'GhCode');
  assert.equal(checked.validation, 'errors');
  assert.equal(checked.diagnostics[0]?.code, 'GhCode');
});

test('a sidecar that never answers yields not_run, and two misses in a row replace the process', async t => {
  // Answers ping so the process starts, then ignores every compile.
  const { sidecar } = sidecarOf(t, `
    if (frame.method === 'ping') { reply({ version: 1, type: 'response', id: frame.id, result: { ready: true, references: {}, rssMb: 1 } }); continue; }
    if (frame.method === 'compile') { continue; }
  `, { deadlineMs: 150 });
  const first = await sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(first.validation, 'not_run');
  assert.equal(first.reason, 'sidecar_timeout', 'a deadline miss is reported as not run, never as a verdict');
  const second = await sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(second.reason, 'sidecar_timeout');
  // The third call has to start a fresh process, which the fake answers again: still not_run, never a false pass.
  const third = await sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(third.validation, 'not_run');
});

test('a missing sidecar binary degrades to not_run instead of failing the save', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-sidecar-absent-'));
  const sidecar = new CompileSidecar({ service: join(directory, 'nope.dll'), references: directory, dotnet: process.execPath });
  t.after(() => { sidecar.close(); rmSync(directory, { recursive: true, force: true }); });
  const result = await sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(result.validation, 'not_run');
  assert.equal(result.reason, 'sidecar_unavailable');
  assert.equal(await sidecar.ping(), undefined);
});

test('a lane the check does not understand is not_run, not a pass', async t => {
  const { sidecar } = sidecarOf(t, answer(`{ validation: 'compiled', diagnostics: [], references: {} }`));
  for (const [lane, reason] of [['GhCode', 'lane_not_supported:GhCode'], [undefined, 'lane_unknown']] as const) {
    const result = await sidecar.compile('class C {}', lane);
    assert.equal(result.validation, 'not_run');
    assert.equal(result.reason, reason);
  }
});

test('an oversized candidate is refused before the process is even asked', async t => {
  const { sidecar } = sidecarOf(t, answer(`{ validation: 'compiled', diagnostics: [], references: {} }`));
  const result = await sidecar.compile('x'.repeat(sidecar.maxSourceBytes + 1), 'CSharpCode');
  assert.equal(result.reason, 'source_too_large');
});

test('a malformed verdict is read as not_run rather than trusted', async t => {
  const { sidecar } = sidecarOf(t, answer(`{ validation: 'definitely-fine', diagnostics: 'nope' }`));
  const result = await sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(result.validation, 'not_run');
  assert.equal(result.reason, 'sidecar_result_invalid');
  assert.deepEqual(result.diagnostics, []);
});

test('two calls in flight both get their own answer', async t => {
  const { sidecar } = sidecarOf(t, answer(`{ validation: 'compiled', diagnostics: [], references: {} }`));
  const [a, b] = await Promise.all([sidecar.compile('class A {}', 'CSharpCode'), sidecar.compile('class B {}', 'CSharpCode')]);
  assert.equal(a!.validation, 'compiled');
  assert.equal(b!.validation, 'compiled');
});

test('a release is bound to the reference set it recorded, and a tampered one disables the check', async t => {
  const { createHash } = await import('node:crypto');
  const { resolveCompileSidecar } = await import('../src/subagents/compile-sidecar.js');
  const root = mkdtempSync(join(tmpdir(), 'aimo-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'services/compile/bin'), { recursive: true });
  mkdirSync(join(root, 'services/compile/references'), { recursive: true });
  writeFileSync(join(root, 'services/compile/bin/AiMo.Compile.Service.dll'), 'binary');
  const reference = join(root, 'services/compile/references/RhinoCommon.dll');
  writeFileSync(reference, 'rhinocommon-bytes');
  const source = (sha: string) => writeFileSync(join(root, 'SOURCE.json'), JSON.stringify({
    schemaVersion: 'aimo.release-source/v1', sourceCommit: 'a'.repeat(40),
    compileSidecar: { service: 'services/compile/bin/AiMo.Compile.Service.dll', referenceDirectory: 'services/compile/references', references: [{ name: 'RhinoCommon.dll', sha256: sha }] },
  }));

  source(createHash('sha256').update(readFileSync(reference)).digest('hex'));
  const ready = resolveCompileSidecar(root);
  assert.equal(ready.status, 'ready');
  ready.sidecar.close();

  // The file the release recorded is not the file on disk any more.
  writeFileSync(reference, 'someone-elses-rhinocommon');
  const tampered = resolveCompileSidecar(root);
  assert.equal(tampered.status, 'unverified');
  const result = await tampered.sidecar.compile('class C {}', 'CSharpCode');
  assert.equal(result.validation, 'not_run');
  assert.equal(result.reason, 'sidecar_unverified', 'an unverifiable reference set is a missing check, never a lenient one');

  rmSync(join(root, 'SOURCE.json'));
  const absent = resolveCompileSidecar(root);
  assert.equal(absent.status, 'absent');
  assert.equal((await absent.sidecar.compile('class C {}', 'CSharpCode')).reason, 'sidecar_absent');
});
