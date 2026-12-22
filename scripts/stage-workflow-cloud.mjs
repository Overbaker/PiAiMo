// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Stage the already-validated workflow delta over the CURRENT release. The
// existing Web and contracts bytes are retained, including later Web hotfixes.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const previous = realpathSync('/opt/aimo-workbench/current');
const evidence = resolve(process.argv[2] ?? '.aimo-build/workflow-20260907');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const directory = '/opt/aimo-workbench/releases/' + stamp + '-workflow';
const hash = value => createHash('sha256').update(value).digest('hex');
const fileHash = file => hash(readFileSync(file));
const allowed = new Set(['gateway', 'pi', 'records', 'sessions', 'tool-schema', 'workflow-errors', 'workflow-metrics']);
const files = folder => readdirSync(folder).filter(name => statSync(join(folder, name)).isFile());
const cloudFolder = 'apps/cloud/dist';
const changed = files(join(root, cloudFolder)).filter(name => !existsSync(join(previous, cloudFolder, name)) || fileHash(join(root, cloudFolder, name)) !== fileHash(join(previous, cloudFolder, name)));
if (!changed.length || changed.some(name => !allowed.has(name.split('.')[0]))) throw new Error('Unexpected or empty workflow Cloud delta');
const contracts = 'packages/contracts/dist';
for (const name of files(join(root, contracts))) if (!existsSync(join(previous, contracts, name)) || fileHash(join(root, contracts, name)) !== fileHash(join(previous, contracts, name))) throw new Error('Contract bytes differ from the running release');
const dependencies = base => JSON.parse(readFileSync(join(base, 'apps/cloud/package.json'), 'utf8')).dependencies;
if (JSON.stringify(dependencies(root)) !== JSON.stringify(dependencies(previous))) throw new Error('Cloud dependencies differ');
if (existsSync(directory)) throw new Error('Staging directory already exists');
mkdirSync(evidence, { recursive: true, mode: 0o700 });
const source = files(join(root, 'apps/cloud/src')).map(name => ({ path: 'apps/cloud/src/' + name, sha256: fileHash(join(root, 'apps/cloud/src', name)) }));
const expected = changed.map(name => ({ path: cloudFolder + '/' + name, sha256: fileHash(join(root, cloudFolder, name)) }));
cpSync(previous, directory, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true, preserveTimestamps: true });
for (const name of changed) cpSync(join(root, cloudFolder, name), join(directory, cloudFolder, name));
cpSync(join(root, '.aimo-build/skills'), join(directory, 'skills'), { recursive: true });
for (const entry of expected) if (fileHash(join(directory, entry.path)) !== entry.sha256 || fileHash(join(root, entry.path)) !== entry.sha256) throw new Error('Build changed during staging');
for (const entry of source) if (fileHash(join(root, entry.path)) !== entry.sha256) throw new Error('Source changed during staging');
const manifest = [];
const walk = (folder, relative = '') => {
  for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!relative && ['node_modules', 'SHA256SUMS'].includes(entry.name)) continue;
    const name = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(join(folder, entry.name), name);
    else if (entry.isFile()) manifest.push(fileHash(join(folder, entry.name)) + '  ' + name);
    else throw new Error('Unexpected release link outside node_modules');
  }
};
walk(directory);
writeFileSync(join(directory, 'SHA256SUMS'), manifest.join('\n') + '\n');
const result = { previous, directory, baseCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), sourceDigest: hash(JSON.stringify(source)), source, changed: expected, manifestSha256: fileHash(join(directory, 'SHA256SUMS')), manifestFiles: manifest.length, contractsUnchanged: true, webUnchanged: true, skillsHash: JSON.parse(readFileSync(join(directory, 'skills/manifest.json'), 'utf8')).contentHash };
writeFileSync(join(evidence, 'staged.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ directory, previous, changedFiles: changed.length, manifestFiles: manifest.length, skillsHash: result.skillsHash }));
