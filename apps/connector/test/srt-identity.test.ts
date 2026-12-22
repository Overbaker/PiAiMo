// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { canonicalJson } from '@aimo/contracts/executor';
import { readLocalAgentIdentity } from '../src/local-agent/srt-sandbox.js';

const paths = [
  '../../node_modules/@anthropic-ai/sandbox-runtime/vendor/srt-win/x64/srt-win.exe',
  '../../node_modules/@earendil-works/pi-coding-agent/package.json',
  'dist/local-agent/srt-supervisor.js',
  'dist/local-agent/tool-executor.js',
  'dist/local-agent/limits.js',
  'pi-tools/bin/rg.exe',
  'pi-tools/bin/fd.exe',
];
const srtPackage = '../../node_modules/@anthropic-ai/sandbox-runtime/package.json';
const piPackage = paths[1]!;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-srt-identity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'app/apps/connector');
  const write = (path: string, bytes: string) => {
    const target = resolve(root, path); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes);
  };
  for (const path of paths) write(path, 'fixture: ' + path);
  write(srtPackage, JSON.stringify({ version: '0.0.81' }));
  write(piPackage, JSON.stringify({ version: '1.5.0' }));
  const identity = { schemaVersion: 'aimo.local-agent/v1', srtVersion: '0.0.81', piVersion: '1.5.0',
    files: Object.fromEntries(paths.map(path => [path, sha256(readFileSync(resolve(root, path)))])) };
  const save = () => write('local-agent.identity.json', JSON.stringify(identity, null, 2) + '\n');
  save();
  return { root, identity, write, save, expected: paths.map(path => resolve(root, path)) };
}
test('packaged identity pins the canonical manifest and is independent of JSON key order', t => {
  const f = fixture(t);
  const pin = readLocalAgentIdentity(f.root, f.expected);
  assert.deepEqual(pin, { image: 'sha256:' + sha256(canonicalJson(f.identity)), piVersion: '1.5.0',
    validatedAt: statSync(join(f.root, 'local-agent.identity.json')).mtime.toISOString(), protocolVersion: 2 });
  f.identity.files = Object.fromEntries(Object.entries(f.identity.files).reverse());
  f.save();
  assert.equal(readLocalAgentIdentity(f.root, f.expected)?.image, pin!.image);
  assert.equal(readLocalAgentIdentity(f.root, paths)?.image, pin!.image);
});
for (const path of paths) {
  test('tampered bytes are refused: ' + path, t => {
    const f = fixture(t); f.write(path, 'tampered');
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  });
  test('missing file is refused: ' + path, t => {
    const f = fixture(t); rmSync(resolve(f.root, path));
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  });
  test('missing manifest entry is refused: ' + path, t => {
    const f = fixture(t); delete f.identity.files[path]; f.save();
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  });
}
test('extra paths with correct digests are refused', t => {
  const f = fixture(t); f.write('dist/extra.js', 'extra');
  f.identity.files['dist/extra.js'] = sha256('extra'); f.save();
  assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  delete f.identity.files[paths[2]!]; f.save();
  assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
});
test('different manifest paths cannot cover the same target twice', t => {
  const f = fixture(t);
  delete f.identity.files[paths[3]!];
  f.identity.files['dist/local-agent/./srt-supervisor.js'] = f.identity.files[paths[2]!]!;
  f.save();
  assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
});
test('absolute and non-portable paths are refused even with correct digests', t => {
  const f = fixture(t); const original = { ...f.identity.files }; const path = paths[2]!;
  for (const alias of [resolve(f.root, path), '/dist/local-agent/srt-supervisor.js',
    'C:/dist/local-agent/srt-supervisor.js', '//server/share/srt-supervisor.js',
    'C:dist/local-agent/srt-supervisor.js', 'dist\\local-agent\\srt-supervisor.js']) {
    f.identity.files = { ...original }; delete f.identity.files[path];
    f.identity.files[alias] = original[path]!; f.save();
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined, alias);
  }
});
test('wrong and malformed digests are refused', t => {
  const f = fixture(t);
  for (const digest of ['0'.repeat(64), 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), '']) {
    f.identity.files[paths[2]!] = digest; f.save();
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  }
});
for (const [field, path, version] of [['srtVersion', srtPackage, '0.0.82'], ['piVersion', piPackage, '1.4.1']] as const) {
  test('manifest version mismatch is refused: ' + field, t => {
    const f = fixture(t); f.identity[field] = version; f.save();
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  });
  test('installed version mismatch is refused even with an updated digest: ' + field, t => {
    const f = fixture(t); const bytes = JSON.stringify({ version }); f.write(path, bytes);
    if (path in f.identity.files) f.identity.files[path] = sha256(bytes);
    f.save();
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  });
}
test('missing or invalid identity fails closed', t => {
  const f = fixture(t);
  rmSync(join(f.root, 'local-agent.identity.json'));
  assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  for (const value of ['{', 'null', '[]', JSON.stringify({ ...f.identity, schemaVersion: 'unknown' }),
    JSON.stringify({ ...f.identity, files: [] })]) {
    f.write('local-agent.identity.json', value);
    assert.equal(readLocalAgentIdentity(f.root, f.expected), undefined);
  }
});
