// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Activate a reviewed, staged Cloud delta with a stopped-service data backup.
// No Windows process, proxy configuration or credential source is modified.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
const productConfig = JSON.parse(readFileSync(new URL('../piaimo.config.json', import.meta.url), 'utf8'));

const evidence = resolve(process.argv[2] ?? '.aimo-build/workflow-20260907');
const staged = JSON.parse(readFileSync(join(evidence, 'staged.json'), 'utf8'));
if (!staged.directory.startsWith('/opt/aimo-workbench/releases/') || !staged.directory.endsWith('-workflow')) throw new Error('Invalid staged release');
if (realpathSync('/opt/aimo-workbench/current') !== staged.previous) throw new Error('Current release changed; stage again');
execFileSync('sha256sum', ['--check', '--quiet', 'SHA256SUMS'], { cwd: staged.directory });
const database = '/var/lib/aimo-workbench/aimo.sqlite';
const facts = () => {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const runs = db.prepare("SELECT data FROM records WHERE bucket='run'").all().map(x => JSON.parse(x.data));
    return { active: runs.filter(r => ['running', 'starting'].includes(r.modelState)).map(r => r.run.runId), executions: db.prepare("SELECT id,data FROM records WHERE bucket='execution' ORDER BY id").all() };
  } finally { db.close(); }
};
const before = facts();
if (before.active.length) throw new Error('A live model run must finish before activation');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const backup = '/var/lib/aimo-workbench-backups/' + stamp + '-workflow';
const temporaryLink = '/opt/aimo-workbench/current-' + stamp;
if (existsSync(backup) || existsSync(temporaryLink)) throw new Error('Activation identity already exists');
mkdirSync('/var/lib/aimo-workbench-backups', { recursive: true, mode: 0o700 });
const service = action => {
  execFileSync('sudo', ['-n', 'systemctl', action, 'aimo-workbench.service'], { stdio: 'pipe' });
  // PartOf propagates stop, but starting Cloud alone does not start this unit.
  if (action === 'start') execFileSync('sudo', ['-n', 'systemctl', 'start', 'pi-tunnel.service'], { stdio: 'pipe' });
};
const switchTo = directory => { symlinkSync(directory, temporaryLink); renameSync(temporaryLink, '/opt/aimo-workbench/current'); };
const receipt = { startedAt: new Date().toISOString(), previous: staged.previous, directory: staged.directory, backup, status: 'starting' };
try {
  service('stop');
  cpSync('/var/lib/aimo-workbench', backup, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true, preserveTimestamps: true });
  switchTo(staged.directory); service('start');
  let healthy = false;
  for (let i = 0; i < 30; i++) {
    try { const response = await fetch('http://127.0.0.1:38190/', { signal: AbortSignal.timeout(2000) }); healthy = response.status === 200; await response.arrayBuffer(); if (healthy) break; } catch {}
    await delay(500);
  }
  if (!healthy) throw new Error('Cloud readiness failed');
  let publicHealthy = false;
  for (let i = 0; i < 15; i++) {
    try { const response = await fetch(productConfig.cloudUrl + '/', { signal: AbortSignal.timeout(3000) }); publicHealthy = response.status === 200; await response.arrayBuffer(); if (publicHealthy) break; } catch {}
    await delay(1000);
  }
  if (!publicHealthy) throw new Error('Public tunnel readiness failed');
  const after = facts();
  if (after.active.length || JSON.stringify(before.executions) !== JSON.stringify(after.executions)) throw new Error('Activation changed execution facts or started a model');
  receipt.pid = Number(execFileSync('systemctl', ['show', 'aimo-workbench.service', '--property=MainPID', '--value'], { encoding: 'utf8' }).trim());
  receipt.executionFactsPreserved = true; receipt.localHttp = 200; receipt.publicHttp = 200; receipt.status = 'activated';
} catch (error) {
  // Same contracts/storage schema, so rollback reads the current volume; never
  // restore old facts over newer execution results or repeat a host operation.
  service('stop'); switchTo(staged.previous); service('start');
  receipt.status = 'rolled_back'; receipt.failure = error instanceof Error ? error.message : 'Activation failed'; process.exitCode = 1;
} finally {
  receipt.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, 'activation.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(receipt));
}
