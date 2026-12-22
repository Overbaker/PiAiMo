// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceProvenance, previousReleaseCommit, assertUnchangedSource } from '../../scripts/release-provenance.mjs';

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'aimo-release-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init'); git('config', 'user.name', 'Release Test'); git('config', 'user.email', 'release-test@localhost');
  writeFileSync(join(root, '.gitignore'), 'dist/\n'); writeFileSync(join(root, 'source.txt'), 'initial');
  git('add', '.'); git('commit', '-m', 'initial');
  return { root, git, initial: git('rev-parse', 'HEAD') };
}

test('required ancestry rejects the independent branch that lacks a deployed feature', t => {
  const r = repository(t); r.git('switch', '-c', 'multi-target');
  writeFileSync(join(r.root, 'source.txt'), 'multi-target'); r.git('commit', '-am', 'feature');
  const feature = r.git('rev-parse', 'HEAD');
  assert.equal(sourceProvenance(r.root, [feature]).sourceCommit, feature);
  r.git('switch', '-c', 'other-feature', r.initial);
  assert.throws(() => sourceProvenance(r.root, [feature]), /omit required commit/);
  assert.throws(() => sourceProvenance(r.root, ['--help']), /explicit commit/);
});

test('dirty tracked and new source cannot acquire committed provenance', t => {
  const r = repository(t);
  writeFileSync(join(r.root, 'source.txt'), 'uncommitted');
  assert.throws(() => sourceProvenance(r.root), /clean and committed/);
  r.git('commit', '-am', 'save'); writeFileSync(join(r.root, 'new-source.txt'), 'new');
  assert.throws(() => sourceProvenance(r.root), /clean and committed/);
});

test('ignored stale dist does not change source identity; clean export excludes it', t => {
  const r = repository(t); const source = sourceProvenance(r.root);
  mkdirSync(join(r.root, 'dist')); writeFileSync(join(r.root, 'dist', 'old.js'), 'obsolete');
  assert.deepEqual(sourceProvenance(r.root), source);
  const archive = execFileSync('git', ['archive', source.sourceCommit], { cwd: r.root });
  const names = execFileSync('tar', ['-tf', '-'], { input: archive, encoding: 'utf8' });
  assert.doesNotMatch(names, /old.js|dist/);
  assert.throws(() => assertUnchangedSource(source, { ...source, sourceCommit: r.initial.slice(1) }), /identity changed/);
});

test('previous-release provenance is required and must be well formed', t => {
  const r = repository(t); const previous = join(r.root, 'dist'); mkdirSync(previous);
  assert.throws(() => previousReleaseCommit(previous));
  writeFileSync(join(previous, 'SOURCE.json'), '{}'); assert.throws(() => previousReleaseCommit(previous), /Invalid/);
  writeFileSync(join(previous, 'SOURCE.json'), JSON.stringify(sourceProvenance(r.root)));
  assert.equal(previousReleaseCommit(previous), r.initial);
});
