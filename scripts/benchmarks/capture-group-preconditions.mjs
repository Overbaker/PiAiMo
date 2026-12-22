// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const destination = resolve(process.argv[2] ?? `${root}/.aimo-build/group-preconditions-corrected-${Date.now()}`);
const saved = resolve(root, '.aimo-build/group-preconditions-before');
const manifest = JSON.parse(readFileSync(`${saved}/manifest.json`));
const paths = ['apps/cloud/src/canvas/agent-edits.ts', 'apps/cloud/src/canvas/fast-planner.ts', 'apps/web/src/design-canvas/group-model.ts'];
const sha = data => createHash('sha256').update(data).digest('hex');
// Refuse existing destination: old evidence is immutable.
mkdirSync(destination);
const provenance = { baselineSource: '.aimo-build/group-preconditions-before', locale: 'en', harnessSha256: sha(readFileSync(`${root}/apps/cloud/test/support/group-preconditions-differential.ts`)), files: {} };
for (const path of paths) {
  const bytes = readFileSync(`${saved}/${path}`);
  if (sha(bytes) !== manifest[path]) throw Error(`saved source SHA mismatch: ${path}`);
  const blob = spawnSync('git', ['show', `5e11:${path}`], { cwd: root });
  provenance.files[path] = { savedSha256: sha(bytes), committed5e11Sha256: blob.status === 0 ? sha(blob.stdout) : null, committedBlobMatchesSaved: blob.status === 0 && sha(blob.stdout) === sha(bytes) };
}
for (const arm of ['before', 'after']) {
  const dir = `${destination}/${arm}`;
  for (const path of ['apps/cloud/src', 'apps/web/src']) cpSync(`${root}/${path}`, `${dir}/${path}`, { recursive: true });
  mkdirSync(`${dir}/apps/cloud/test/support`, { recursive: true });
  cpSync(`${root}/apps/cloud/test/support/group-preconditions-differential.ts`, `${dir}/apps/cloud/test/support/group-preconditions-differential.ts`);
  writeFileSync(`${dir}/package.json`, '{"type":"module"}');
  if (arm === 'before') for (const path of paths) cpSync(`${saved}/${path}`, `${dir}/${path}`);
  writeFileSync(`${dir}/capture.ts`, `Object.defineProperty(globalThis, 'navigator', {value:{language:'en',languages:['en']}, configurable:true});
const {groupingCases,observeGrouping}=await import('./apps/cloud/test/support/group-preconditions-differential.js');
const {locale}=await import('./apps/web/src/i18n.js');
const rows=groupingCases().map(observeGrouping);
console.log(JSON.stringify({locale,rows},null,2));`);
  const result = spawnSync(`${root}/node_modules/.bin/tsx`, [`${dir}/capture.ts`], { cwd: `${root}/apps/cloud`, encoding: 'utf8' });
  writeFileSync(`${destination}/${arm}.stderr.txt`, result.stderr);
  if (result.status !== 0) throw Error(`${arm} capture failed; inspect ${destination}/${arm}.stderr.txt`);
  const parsed = JSON.parse(result.stdout);
  if (parsed.locale !== 'en') throw Error('locale mismatch');
  writeFileSync(`${destination}/${arm}.json`, result.stdout);
}
writeFileSync(`${destination}/provenance.json`, JSON.stringify(provenance, null, 2));
console.log(destination);
