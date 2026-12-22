// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import assert from 'node:assert/strict';
import { checkOrchestratorPackage } from './check-agent-orchestrator.mjs';

const root = resolve(import.meta.dirname, '..');
const modules = ['packages/contracts', 'packages/agent-orchestrator', 'apps/cloud', 'apps/connector', 'apps/web'];
const expected = ['@aimo/contracts', '@aimo/agent-orchestrator', '@aimo/cloud', '@aimo/connector', '@aimo/web'];
const failures = [];

function checkGraph(graph) {
  const visiting = new Set();
  const visited = new Set();
  function visit(name) {
    if (visiting.has(name)) throw new Error(`Dependency cycle at ${name}`);
    if (visited.has(name)) return;
    visiting.add(name);
    for (const dependency of graph.get(name) ?? []) if (graph.has(dependency)) visit(dependency);
    visiting.delete(name);
    visited.add(name);
  }
  for (const name of graph.keys()) visit(name);
}

function checkImport(owner, specifier) {
  if ((owner === '@aimo/web' || owner === '@aimo/contracts') &&
      /^(node:|@earendil-works\/|@mariozechner\/|@aimo\/(cloud|connector|agent-orchestrator))/.test(specifier)) {
    throw new Error(`${owner} imports server implementation ${specifier}`);
  }
  if (/^(\.\.\/){2,}.*(apps|packages)\/.*\/src\//.test(specifier)) {
    throw new Error(`Cross-package private source import ${specifier}`);
  }
  if (/testkit|\/test\//.test(specifier)) throw new Error(`Production imports test source ${specifier}`);
}

function files(directory) {
  let result = [];
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'test', 'tests', 'fixtures'].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) result = result.concat(files(path));
      else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) result.push(path);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return result;
}

const graph = new Map();
for (const [index, directory] of modules.entries()) {
  try {
    const manifest = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8'));
    assert.equal(manifest.name, expected[index], `Package identity in ${directory}`);
    assert.equal(manifest.type, 'module', `ESM required in ${directory}`);
    const dependencies = Object.keys(manifest.dependencies ?? {});
    graph.set(manifest.name, dependencies);
    for (const dependency of dependencies) checkImport(manifest.name, dependency);
    for (const path of files(join(root, directory, 'src'))) {
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(/(?:from\s*|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g)) {
        try { checkImport(manifest.name, match[1]); }
        catch (error) { failures.push(`${relative(root, path)}: ${error.message}`); }
      }
    }
  } catch (error) { failures.push(`${directory}: ${error.message}`); }
}
try { checkGraph(graph); } catch (error) { failures.push(error.message); }
try { checkOrchestratorPackage(join(root, 'packages/agent-orchestrator')); } catch (error) { failures.push(error.message); }

// Reverse checks exercise the same rules without mutating the shared working tree.
assert.throws(() => checkImport('@aimo/web', 'node:net'));
assert.throws(() => checkImport('@aimo/contracts', '@earendil-works/pi-coding-agent'));
assert.throws(() => checkImport('@aimo/web', '@aimo/cloud'));
assert.throws(() => checkImport('@aimo/web', '@aimo/agent-orchestrator/pi'));
assert.throws(() => checkGraph(new Map([['a', ['b']], ['b', ['a']]])));
assert.doesNotThrow(() => checkImport('@aimo/web', '@aimo/contracts'));
if (failures.length) {
  process.stderr.write(`${failures.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('Workspace identities, dependency direction, orchestrator provenance and reverse guard checks passed.\n');
}
