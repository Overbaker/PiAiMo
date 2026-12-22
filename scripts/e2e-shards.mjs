// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Splits the Playwright suite into shards; each shard starts its own test server on its own port,
// so specs never share server state. Extra arguments are passed to `playwright test`.
// Design workflows are enabled unless AIMO_E2E_DESIGN_WORKFLOWS is set; without them most canvas specs fail.
// usage: node scripts/e2e-shards.mjs [--shards N] [playwright args ...]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const shardsAt = args.indexOf('--shards');
// Each shard holds a test server plus a Chromium; budget about 2 GiB per shard of free memory.
// A wrapper's local fallback can use a smaller budget than the host-wide free-memory estimate.
const requested = shardsAt >= 0 ? Number(args.splice(shardsAt, 2)[1]) : Number(process.env.AIMO_E2E_SHARDS ?? Math.max(1, Math.min(4, Math.floor(freemem() / 2 ** 31))));
// Playwright shards by file here (fullyParallel is off), so never start more servers than named spec files.
const isSpec = arg => /\.spec\.ts(?::\d+)*$/.test(arg);
const isPdfSpec = arg => /(?:^|\/)design-canvas-pdf-constraints\.spec\.ts(?::\d+)*$/.test(arg);
const namedSpecs = args.filter(isSpec);
const customConfig = args.some(arg => arg === '--config' || arg.startsWith('--config='));
// This spec needs a different service workspace and scripted model. Never enable that fixture on a shared
// general server: run it once under its own config, both for a named reproduction and for the full suite.
const runPdf = !customConfig && (!namedSpecs.length || namedSpecs.some(isPdfSpec));
const generalArgs = runPdf ? args.filter(arg => !isPdfSpec(arg)) : args;
const runGeneral = !runPdf || !namedSpecs.length || namedSpecs.some(arg => !isPdfSpec(arg));
const named = generalArgs.filter(isSpec).length;
const shards = named ? Math.min(requested, named) : requested;
// Default ports start away from 38173 so shards do not collide with a plain `playwright test` run.
const basePort = Number(process.env.AIMO_E2E_PORT ?? 38300);

const run = (index, total, runArgs, label, skipPdf = false) => new Promise(done => {
  const port = basePort + 10 * index;
  // Run the CLI through node directly: `npx` is `npx.cmd` on Windows and cannot be spawned without a shell.
  const child = spawn(process.execPath, [resolve(root, 'node_modules/@playwright/test/cli.js'), 'test', `--shard=${label === 'pdf' ? 1 : index + 1}/${total}`, `--output=.aimo-build/e2e-results/${label === 'pdf' ? 'pdf' : `shard-${index + 1}`}`, ...runArgs], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { AIMO_E2E_DESIGN_WORKFLOWS: '1', ...process.env, ...(skipPdf ? { AIMO_E2E_SKIP_PDF_CONSTRAINTS: '1' } : {}), AIMO_E2E_PORT: String(port) },
  });
  let pending = '';
  const prefix = chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      process.stdout.write(`[${label}] ${line}\n`);
      if (/^\s+\d+\) |^\s+\d+ (failed|flaky|passed|skipped|did not run)/.test(line)) summary.push(`[${label}] ${line.trim()}`);
    }
  };
  child.stdout.on('data', prefix);
  child.stderr.on('data', prefix);
  child.on('close', code => { if (pending) process.stdout.write(`[${label}] ${pending}\n`); done(code); });
});

const summary = [];
console.log(`Running Playwright in ${runGeneral ? shards : 0} general shard(s)${runPdf ? ' plus the isolated PDF constraints config' : ''}.`);
const codes = runGeneral ? await Promise.all(Array.from({ length: shards }, (_, index) => run(index, shards, generalArgs, `${index + 1}/${shards}`, !customConfig))) : [];
codes.forEach((code, index) => summary.push(`shard ${index + 1}/${shards}: exit ${code}`));
if (runPdf) {
  const pdfArgs = [...args.filter(arg => !isSpec(arg)), ...namedSpecs.filter(isPdfSpec)];
  if (!namedSpecs.some(isPdfSpec)) pdfArgs.push('tests/e2e/design-canvas-pdf-constraints.spec.ts');
  pdfArgs.push('--config=playwright.pdf-constraints.config.ts');
  const code = await run(runGeneral ? shards : 0, 1, pdfArgs, 'pdf');
  codes.push(code); summary.push(`pdf: exit ${code}`);
}
// E2E runs in the background and never gates a release; this file is what to check afterwards.
let commit = process.env.AIMO_E2E_COMMIT ?? 'unknown';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* source copy without .git */ }
const report = [`${new Date().toISOString()} ${commit} ${codes.every(code => code === 0) ? 'PASS' : 'FAIL'} args: ${args.join(' ') || '(full suite)'}`, ...summary].join('\n');
mkdirSync(resolve(root, '.aimo-build/e2e-results'), { recursive: true });
writeFileSync(resolve(root, '.aimo-build/e2e-results/last-run.txt'), `${report}\n`);
console.log(`\n${report}\n(written to .aimo-build/e2e-results/last-run.txt)`);
process.exitCode = codes.some(code => code !== 0) ? 1 : 0;
