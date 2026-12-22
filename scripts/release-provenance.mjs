// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Require the exact committed input tree, not a label attached to loose dist files. */
export function sourceProvenance(root, requiredAncestors = []) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (git(['status', '--porcelain', '--untracked-files=normal'])) throw new Error('Release source must be clean and committed.');
  const sourceCommit = git(['rev-parse', 'HEAD']);
  const sourceTree = git(['rev-parse', 'HEAD^{tree}']);
  const resolved = requiredAncestors.map(ref => {
    if (!/^[0-9a-f]{7,64}$/i.test(ref)) throw new Error('Required ancestors must be explicit commit IDs.');
    const commit = git(['rev-parse', '--verify', ref + '^{commit}']);
    const result = spawnSync('git', ['merge-base', '--is-ancestor', commit, sourceCommit], { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`Release would omit required commit ${commit}.`);
    return commit;
  });
  return { schemaVersion: 'aimo.release-source/v1', sourceCommit, sourceTree, requiredAncestors: [...new Set(resolved)].sort() };
}

export function previousReleaseCommit(directory) {
  const previous = JSON.parse(readFileSync(join(directory, 'SOURCE.json'), 'utf8'));
  if (previous.schemaVersion !== 'aimo.release-source/v1' || !/^[0-9a-f]{40,64}$/.test(previous.sourceCommit ?? '')) throw new Error('Invalid previous release source provenance.');
  return previous.sourceCommit;
}

export function assertUnchangedSource(expected, actual) {
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('Source identity changed during the release build.');
}
