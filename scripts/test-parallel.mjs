// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Runs workspace `test` scripts two at a time (apps first, so the long cloud suite starts immediately)
// and prints each suite's output when it finishes. More jobs oversubscribe the CPU and break timing tests.
// usage: node scripts/test-parallel.mjs [--jobs N] [workspace ...]
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const jobsAt = args.indexOf('--jobs');
const jobs = jobsAt >= 0 ? Number(args.splice(jobsAt, 2)[1]) : 2;
const workspaces = args.length ? args : ['apps', 'packages'].flatMap(group =>
  readdirSync(join(root, group)).map(name => `${group}/${name}`)
    .filter(path => existsSync(join(root, path, 'package.json')) && JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')).scripts?.test));

const run = workspace => new Promise(done => {
  const started = Date.now();
  const child = spawn('npm', ['test', '-w', workspace], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stderr.on('data', chunk => chunks.push(chunk));
  child.on('close', code => {
    const seconds = Math.round((Date.now() - started) / 1000);
    process.stdout.write(`\n===== ${workspace} (exit ${code}, ${seconds}s) =====\n${Buffer.concat(chunks)}`);
    done({ workspace, code, seconds });
  });
});

const queue = [...workspaces], results = [];
await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
  while (queue.length) results.push(await run(queue.shift()));
}));
console.log('\n===== summary =====');
for (const { workspace, code, seconds } of results) console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${workspace} ${seconds}s`);
process.exitCode = results.some(result => result.code !== 0) ? 1 : 0;
