// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export function checkOrchestratorImport(file, specifier) {
  assert.ok(!/(?:apps\/.*\/src|@aimo\/(?:cloud|web|connector)|pi-subagents|\/workflow\/|\/schedule|\/ui\/)/.test(specifier), `Runtime coupling: ${file}: ${specifier}`);
  if (file.startsWith('src/core/')) assert.ok(!/(?:@earendil-works|node:|(?:^|\/)pi(?:\/|$))/.test(specifier), `Core imports runtime: ${file}: ${specifier}`);
}
export function checkOrchestratorPackage(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'vendor/SOURCE-MANIFEST.json'), 'utf8'));
  assert.match(manifest.commit, /^[0-9a-f]{40}$/);
  assert.match(readFileSync(join(root, 'vendor', manifest.license), 'utf8'), /MIT License/);
  const required = ['src/vendor/abortable.ts', 'src/vendor/usage.ts', 'src/pi/session-output.ts', 'src/pi/structured-output.ts', 'src/pi/runner.ts', 'src/core/orchestrator.ts'];
  for (const target of required) assert.ok(manifest.sources.some(entry => entry.target === target), `Missing source provenance: ${target}`);
  for (const entry of manifest.sources) {
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    const bytes = readFileSync(join(root, entry.target));
    if (entry.mode === 'verbatim') assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, `Unrecorded vendor mutation: ${entry.target}`);
    for (const test of entry.tests) readFileSync(join(root, test));
  }
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) for (const match of readFileSync(path, 'utf8').matchAll(/(?:from\s*|import\s*\(\s*)['"]([^'"]+)['"]/g)) checkOrchestratorImport(relative(root, path), match[1]);
    }
  };
  walk(join(root, 'src'));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  checkOrchestratorPackage(resolve(import.meta.dirname, '../packages/agent-orchestrator'));
  assert.throws(() => checkOrchestratorImport('src/core/queue.ts', '@earendil-works/pi-coding-agent'));
  assert.throws(() => checkOrchestratorImport('src/pi/runner.ts', '@tintinweb/pi-subagents'));
  assert.throws(() => checkOrchestratorImport('src/core/queue.ts', '../pi/runner.js'));
  process.stdout.write('Orchestrator boundaries, pinned source provenance and reverse import guards passed.\n');
}
