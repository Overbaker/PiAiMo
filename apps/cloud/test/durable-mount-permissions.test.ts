// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, chownSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationContainer } from '@aimo/durable-host';
import { cloudConversationEnvironment } from '../src/durable/environment.js';
import { DEFAULT_SANDBOX_IMAGE } from '../src/sandbox/config.js';

function treeMode(path: string, directoryMode: number, fileMode: number, repair = false): void {
  const stat = lstatSync(path);
  const mode = stat.isDirectory() ? directoryMode : fileMode;
  if (repair) chmodSync(path, mode);
  else assert.equal(stat.mode & 0o777, mode, path);
  if (stat.isDirectory()) for (const name of readdirSync(path)) treeMode(join(path, name), directoryMode, fileMode, repair);
}

async function materialized() {
  const directory = mkdtempSync(join(import.meta.dirname, '.mount-modes-'));
  const hash = 'a'.repeat(64);
  const context = { tenant: 'tenant', principalId: 'principal', projectId: 'project', conversationId: 'conversation' };
  const scratch = join(directory, 'durable-context/conversation/scratch');
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  if (process.getuid?.() === 0) chownSync(scratch, 10001, 10001);
  const scratchStat = lstatSync(scratch);
  let container!: ConversationContainer;
  const runner = { open: async (value: ConversationContainer) => { container = value; return {}; } };
  const sessions = { bundle: { manifest: { contentHash: 'sha256:' + hash }, contents: {
    'design/SKILL.md': 'skill', 'design/references/nested/page.md': 'reference', 'openspec/SKILL.md': 'formal',
  } } };
  const snapshot = { pages: async () => ({ ok: true, value: [
    { path: '/aimo/host/snapshot/catalog/nested/page.md', content: 'host' },
    { path: '/aimo/conversation/nested/page.md', content: 'conversation' },
  ] }) };
  const authority = { authorize: () => ({ ok: true, value: undefined }) };
  const create = () => cloudConversationEnvironment(sessions as never, directory, authority as never, snapshot as never, runner as never, async () => ({ snapshotId: 'snapshot', formalSpecs: false, pages: [] }));
  try {
    const factory = create();
    const mask = process.umask(0o077);
    try { await factory(context); } finally { process.umask(mask); }
    const roots = container.mounts.filter(mount => mount.readOnly).map(mount => mount.source);
    for (const root of roots) treeMode(root, 0o755, 0o644);
    for (const materialize of [factory, create()]) {
      for (const root of roots) treeMode(root, 0o700, 0o600, true);
      await materialize(context);
      for (const root of roots) treeMode(root, 0o755, 0o644);
    }
    assert.equal(lstatSync(directory).mode & 0o777, 0o700);
    assert.deepEqual([lstatSync(scratch).uid, lstatSync(scratch).gid, lstatSync(scratch).mode], [scratchStat.uid, scratchStat.gid, scratchStat.mode]);
    return { directory, container, hash };
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
}

test('read-only mount trees use 0755/0644 with restrictive umask and repair reuse without changing private parents or scratch', async () => {
  const f = await materialized();
  try { assert.ok(f.container.mounts.some(mount => mount.target === '/aimo/conversation')); }
  finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('UID 10001 can read materialized context in an offline Docker container', { skip: process.env.AIMO_SANDBOX_ENABLED !== '1' }, async t => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    execFileSync('docker', ['image', 'inspect', DEFAULT_SANDBOX_IMAGE], { stdio: 'ignore', timeout: 10_000 });
  } catch { t.skip('Docker or the preinstalled sandbox image is unavailable'); return; }
  const f = await materialized();
  try {
    const mounts = f.container.mounts.filter(mount => mount.readOnly).flatMap(mount => ['--mount', `type=bind,source=${mount.source},target=${mount.target},readonly`]);
    const output = execFileSync('docker', ['run', '--rm', '--pull=never', '--network=none', '--user', '10001:10001', '--read-only',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', ...mounts, '--entrypoint', 'node', DEFAULT_SANDBOX_IMAGE, '-e',
      'const fs=require("fs");for(const path of process.argv.slice(1)){console.log(fs.readFileSync(fs.realpathSync(path),"utf8"));}',
      `/aimo/skills/${f.hash}/design/SKILL.md`, '/aimo/host/snapshot/catalog/nested/page.md', '/aimo/conversation/nested/page.md'],
    { encoding: 'utf8', timeout: 30_000 });
    assert.equal(output.trim(), 'skill\nhost\nconversation');
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});
