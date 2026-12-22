// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonlPeer } from '../src/stdio/index.js';
import { scope, policy, source, candidate, event } from './fixture.js';

test('symmetric JSONL handles nested reverse-port calls, cancellation and disconnect', async () => {
  const ab = new PassThrough(), ba = new PassThrough();
  const a = new JsonlPeer(ba, ab), b = new JsonlPeer(ab, ba);
  a.handle('source.read', async p => ({ text: (p as { id: string }).id }));
  b.handle('review', async p => b.call('source.read', p));
  assert.deepEqual(await a.call('review', { id: 'evidence' }), { text: 'evidence' });
  b.handle('wait', async (_, signal) => new Promise(r => signal.addEventListener('abort', () => r('cancelled'), { once: true })));
  await assert.rejects(a.call('wait', {}, 10), /rpc_cancelled/);
  const pending = a.call('wait', {}, 1000); a.close(); await assert.rejects(pending, /rpc_closed/); b.close();
});

test('invalid or oversized wire frames close the peer without executing handlers', async () => {
  for (const frame of ['{"version":2,"id":"bad","type":"request"}\n', 'x'.repeat(1024 * 1024 + 1)]) {
    const input = new PassThrough(), output = new PassThrough(), peer = new JsonlPeer(input, output);
    let calls = 0; peer.handle('write', async () => { calls++; });
    input.write(frame);
    await assert.rejects(peer.call('write', {}), /rpc_closed/); assert.equal(calls, 0); peer.close();
  }
});

test('packaged CLI runs outside workspace, persists state and switches adapters', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'experience-process-'));
  const pkg = join(directory, 'pkg'), packageRoot = fileURLToPath(new URL('..', import.meta.url));
  cpSync(join(packageRoot, 'dist'), join(pkg, 'dist'), { recursive: true });
  cpSync(join(packageRoot, 'package.json'), join(pkg, 'package.json'));
  const s = source(), c = candidate(s);
  const modules = { revision: 1, mode: 'active', source: 'local', policy: 'local', artifact: 'local', review: 'fixture', index: 'disabled', capacity: 'local' };
  writeFileSync(join(directory, 'config.json'), JSON.stringify(modules));
  writeFileSync(join(directory, 'adapters.mjs'), `
    import { RegisteredSources, ScopedPolicy, FileArtifacts, LocalCapacity, unavailableIndex } from './pkg/dist/adapters/index.js';
    export function createAdapters() {
      const sources = new RegisteredSources(), policies = new ScopedPolicy();
      sources.add(${JSON.stringify(scope)}, ${JSON.stringify(s)}); policies.set(${JSON.stringify(scope)}, ${JSON.stringify(policy)});
      return { source:{local:sources}, policy:{local:policies}, artifact:{local:new FileArtifacts(${JSON.stringify(join(directory, 'artifacts'))})},
        index:{disabled:unavailableIndex}, capacity:{local:new LocalCapacity()},
        review:{fixture:{async review(req){return {candidates:[${JSON.stringify(c)}],observedModel:req.model,usage:{input:1,output:1,cacheRead:0,cacheWrite:0,cost:0}}}}} };
    }`);
  const start = () => {
    const child = spawn(process.execPath, [join(pkg, 'dist/cli.js'), 'serve', '--database', join(directory, 'db.sqlite'), '--config', join(directory, 'config.json'), '--adapters', join(directory, 'adapters.mjs')], { cwd: directory, stdio: ['pipe', 'pipe', 'pipe'] });
    const peer = new JsonlPeer(child.stdout, child.stdin);
    let stderr = ''; child.stderr.on('data', c => stderr += c);
    const exit = new Promise<number | null>(r => child.once('exit', code => r(code)));
    return { child, peer, async stop() { peer.close(); child.stdin.end(); assert.equal(await exit, 0, stderr); } };
  };
  let session = start();
  try {
    await session.peer.call('ingest', { scope, event: event(s) });
    const tick = await session.peer.call<{ job: { state: string } }>('tick', {}); assert.equal(tick.job.state, 'proposed');
    const list = await session.peer.call<{ items: { id: string }[] }>('list', { scope }); assert.equal(list.items.length, 1);
    const recall = await session.peer.call<{ status: string }>('search', { scope, query: 'tree', environment: { host: 'GH8' } }); assert.equal(recall.status, 'degraded');
    await session.peer.call('switch', { expected: 1, modules: { ...modules, revision: 2, mode: 'off' } });
    await session.stop(); session = start();
    assert.equal((await session.peer.call<{ mode: string }>('modules', {})).mode, 'off');
    assert.equal((await session.peer.call<{ items: unknown[] }>('list', { scope })).items.length, 1);
  } finally { await session.stop(); rmSync(directory, { recursive: true, force: true }); }
});
