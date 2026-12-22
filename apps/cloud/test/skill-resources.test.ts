// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadBundle } from '../src/pi.js';

test('method publication pins references and rejects tampering or symlink escape without loading ambient files', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-method-publication-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const publication = join(directory, 'publication');
  execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', publication], { cwd: resolve(import.meta.dirname, '../../..') });
  const path = join(publication, 'manifest.json'); const bundle = loadBundle(path);
  assert.ok(bundle.manifest.skills.some(skill => skill.name === 'aimo-design'));
  assert.equal(bundle.manifest.resources?.length, 14);
  const resource = bundle.manifest.resources![0]!; const content = bundle.contents[resource.relativePath]!;
  writeFileSync(join(publication, resource.relativePath), content + '\nTAMPERED');
  assert.throws(() => loadBundle(path), /hash does not match/);
  writeFileSync(join(publication, resource.relativePath), content);
  const outside = join(directory, 'outside.txt'); writeFileSync(outside, 'TEST_ONLY_OUTSIDE_CONTENT');
  symlinkSync(outside, join(publication, 'aimo-design/references/escape.md'));
  const manifest = JSON.parse(readFileSync(path, 'utf8')); manifest.resources.push({ skillName: 'aimo-design', name: 'escape', description: 'fixture', relativePath: 'aimo-design/references/escape.md' });
  writeFileSync(path, JSON.stringify(manifest));
  assert.throws(() => loadBundle(path), /escapes its declared root/);
  assert.equal(bundle.contents[resource.relativePath], content, 'already-loaded publication remains pinned');
});
