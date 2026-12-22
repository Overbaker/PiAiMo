// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { HybridModuleRegistry, ModuleJobs, object, type Json } from '../src/core/index.js';
import { createGenerationAdapter, type GenerationTransport } from '../src/adapters/index.js';
import { FileJobs } from '../src/runtime/index.js';
import { asset, context, frame, hash, id, input, outputDir } from './helpers.js';

const generationInput = (prompt = 'A curved pavilion roof') => ({ ...input(), assets: [], schema: 'text-generation/v1', representation: 'mesh', topology: 'independent-parts' as const, payload: { prompt, frame } as unknown as Json });
const config = { model: 'v3.1-20260211', maxPolls: 1, pollIntervalMs: 0 };
type Fault = 'none' | 'lost-submit-response' | 'unknown-status' | 'download-fails' | 'pending';
/** A fake paid provider: counts real submissions and serves task state independently of the client. */
function provider() {
  const state = { submissions: 0, gets: 0, downloads: 0, fault: 'none' as Fault, taskStatus: 'success' };
  let hang: Promise<void> | undefined;
  const transport: GenerationTransport = {
    request: async (method, path) => {
      if (method === 'POST') { state.submissions++; if (state.fault === 'lost-submit-response') throw new Error('socket hang up after the provider accepted the task'); return { code: 0, data: { task_id: 'task-' + state.submissions } }; }
      state.gets++; if (hang) await hang;
      const taskId = decodeURIComponent(path.split('/').at(-1)!);
      if (state.fault === 'unknown-status') return { code: 0, data: { task_id: taskId, status: 'banned-by-moderation?' } };
      if (state.fault === 'pending') return { code: 0, data: { task_id: taskId, status: 'running' } };
      return { code: 0, data: { task_id: taskId, status: state.taskStatus, output: { model_url: 'https://cdn.example/' + taskId + '.glb' } } };
    },
    importModel: async (_url, f, source) => { state.downloads++; if (state.fault === 'download-fails') throw new Error('download failed'); return { ...asset('generated-' + source), frame: f, sourceRefs: [source] }; },
    wait: async () => {},
  };
  return { state, transport, hangUntil: (p: Promise<void> | undefined) => { hang = p; } };
}
function setup(t: test.TestContext, dir = outputDir('jobs')) {
  const p = provider(), registry = new HybridModuleRegistry(); registry.register(createGenerationAdapter('tripo', p.transport));
  registry.select('shape.generate', { moduleId: 'tripo-text-generation', version: '1', config });
  const store = new FileJobs(dir); t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { p, registry, store, dir, jobs: new ModuleJobs(registry, store, id, hash) };
}

test('lost submit response: outcome stays unknown and nothing is submitted again', async t => {
  const { p, jobs } = setup(t); p.state.fault = 'lost-submit-response';
  const job = jobs.prepare('project-1', 'gen-1', 'shape.generate', generationInput()), result = await job.run(context());
  assert.equal(result.state, 'unknown'); assert.equal(result.provider, undefined);
  assert.equal((await jobs.reconcile('project-1', job.record.id, context())).action, 'not_reconcilable');
  await assert.rejects(jobs.prepare('project-1', 'gen-1', 'shape.generate', generationInput()).run(context()), /job_not_queued/);
  assert.equal(p.state.submissions, 1, 'exactly one paid submission');
});

test('unknown provider status and failed download recover by query only, with the original provider identity', async t => {
  const { p, jobs } = setup(t);
  for (const fault of ['unknown-status', 'download-fails'] as const) {
    p.state.fault = fault; const before = p.state.submissions;
    const job = jobs.prepare('project-1', 'gen-' + fault, 'shape.generate', generationInput(fault)), result = await job.run(context());
    assert.equal(result.state, 'unknown'); assert.deepEqual(result.provider, { name: 'tripo', jobId: 'task-' + (before + 1) });
    const stillBroken = await jobs.reconcile('project-1', job.record.id, context());
    assert.equal(stillBroken.action, 'still_unknown'); assert.equal(stillBroken.record.attempts, 1);
    p.state.fault = 'none';
    const recovered = await jobs.reconcile('project-1', job.record.id, context());
    assert.equal(recovered.action, 'recovered'); assert.equal(recovered.record.state, 'succeeded');
    assert.equal(object(recovered.record.output!.payload).taskId, 'task-' + (before + 1));
    assert.equal(p.state.submissions, before + 1, 'recovery never re-submits');
  }
});

test('same key with different parameters is rejected; same key and payload is the same job', async t => {
  const { p, jobs } = setup(t);
  const a = jobs.prepare('project-1', 'gen-x', 'shape.generate', generationInput()), b = jobs.prepare('project-1', 'gen-x', 'shape.generate', generationInput());
  assert.equal(a.record.id, b.record.id);
  assert.throws(() => jobs.prepare('project-1', 'gen-x', 'shape.generate', generationInput('A different roof')), /submission_conflict/);
  assert.equal((await a.run(context())).state, 'succeeded');
  assert.equal((await b.run(context())).state, 'succeeded', 'the retry returns the recorded result without executing');
  assert.equal(p.state.submissions, 1);
});

test('restart: a running job becomes interrupted, keeps its receipt on disk and is reconciled without new work', async t => {
  const dir = outputDir('restart'), { p, store, registry } = setup(t, dir);
  let release!: () => void; p.hangUntil(new Promise<void>(r => release = r));
  const jobs = new ModuleJobs(registry, store, id, hash), abandon = new AbortController();
  const job = jobs.prepare('project-1', 'gen-restart', 'shape.generate', generationInput());
  const running = job.run({ ...context(abandon.signal) });
  while (!store.get('project-1', job.record.id)?.provider) await new Promise(r => setTimeout(r, 5));
  // Simulated crash: a new process opens the same durable directory while the old attempt is gone.
  const restarted = new FileJobs(dir), afterRestart = new ModuleJobs(registry, restarted, id, hash);
  const interrupted = afterRestart.recoverAfterRestart('project-1');
  assert.deepEqual(interrupted.map(r => [r.id, r.state, r.provider?.jobId]), [[job.record.id, 'interrupted', 'task-1']]);
  p.hangUntil(undefined); const recovered = await afterRestart.reconcile('project-1', job.record.id, context());
  assert.equal(recovered.action, 'recovered'); assert.equal(p.state.submissions, 1);
  // The abandoned attempt finishing later cannot overwrite the reconciled record.
  release(); abandon.abort(); await running;
  assert.equal(restarted.get('project-1', job.record.id)?.state, 'succeeded');
  assert.equal(new FileJobs(dir).get('project-1', job.record.id)?.state, 'succeeded', 'durable record keeps the reconciled state');
  restarted.close();
});

test('a late result after cancellation is recorded for accounting and never published', async t => {
  const { p, jobs } = setup(t); p.state.fault = 'pending';
  const job = jobs.prepare('project-1', 'gen-late', 'shape.generate', generationInput()), result = await job.run(context());
  assert.equal(result.state, 'unknown'); jobs.cancel('project-1', job.record.id);
  p.state.fault = 'none';
  const late = await jobs.reconcile('project-1', job.record.id, context());
  assert.equal(late.action, 'late_result_recorded'); assert.equal(late.record.state, 'cancelled'); assert.equal(late.record.output, undefined);
  assert.equal(late.record.lateResult?.assets.length, 1); assert.equal(p.state.submissions, 1);
});

test('a second process cannot open a store owned by a live process; this process may reopen it', async t => {
  const dir = outputDir('lock'), store = new FileJobs(dir); t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  // This process may open the store again (crash-restart in this process).
  new FileJobs(dir).close();
  // Another process cannot while this one holds it.
  const script = `import { FileJobs } from ${JSON.stringify(new URL('../src/runtime/file-jobs.ts', import.meta.url).pathname)}; try { new FileJobs(${JSON.stringify(dir)}); process.exit(0); } catch (error) { process.exit(String(error).includes('job_store_locked') ? 3 : 1); }`;
  const code = await new Promise(resolve => spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { stdio: 'inherit' }).once('exit', resolve));
  assert.equal(code, 3);
});

test('a store that fails to open releases its lock', t => {
  const dir = outputDir('lock-fail'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(dir + '/jobs', { recursive: true }); writeFileSync(dir + '/jobs/broken.json', '{');
  assert.throws(() => new FileJobs(dir));
  rmSync(dir + '/jobs/broken.json');
  const script = `import { FileJobs } from ${JSON.stringify(new URL('../src/runtime/file-jobs.ts', import.meta.url).pathname)}; new FileJobs(${JSON.stringify(dir)}).close();`;
  return new Promise<void>(resolve => spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { stdio: 'inherit' }).once('exit', code => { assert.equal(code, 0, 'another process can open it'); resolve(); }));
});
