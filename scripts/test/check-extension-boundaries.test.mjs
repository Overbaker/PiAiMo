// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import fc from 'fast-check';
import { checkExtensionBoundaries } from '../check-extension-boundaries.mjs';

function fixture(t, source, packageName = 'ext-example', filename = 'src/index.ts') {
  const root = mkdtempSync(join(import.meta.dirname, '.extension-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageRoot = join(root, 'packages', packageName);
  const file = join(packageRoot, filename);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: `@aimo/${packageName}`, type: 'module' }));
  writeFileSync(file, source);
  return { root, packageRoot, file };
}

test('P18: clean optional and core fixtures use only their allowed imports', t => {
  const { root } = fixture(t, `
    import { Type, type HostApi } from '@aimo/host-api';
    import type * as PiTypes from '@earendil-works/pi-durable';
    import { defineExtension, defineTool as tool, defineDoc, defineTask,
      section, hook, wrapTool, wrapSection, CompactionTask, GenerationTask, ToolTask,
      type Extension } from '@earendil-works/pi-durable';
    export { defineTool as exportedTool } from '@earendil-works/pi-durable';
    export { type Harness as HarnessType } from '@earendil-works/pi-durable';
    export type * from '@earendil-works/pi-durable';
    type Tool = import('@earendil-works/pi-durable').ToolRegistration;
    const { defineTool: dynamicTool } = await import('@earendil-works/pi-durable');
    const wrap = (await import('@earendil-works/pi-durable')).wrapTool;
    const section = (await import('@earendil-works/pi-durable'))['section'];
    const api = await import('@aimo/host-api');
    import './helper.js';
    export * from './helper.js';
    const local = await import('./helper.js');
    // import { Harness } from 'forbidden';
    const text = "export * from 'forbidden'";
    const template = \`import('forbidden')\`;
    const regexp = /import\('forbidden'\)/;
  `);
  const core = join(root, 'packages/ext-aimo-core/src');
  mkdirSync(core, { recursive: true });
  writeFileSync(join(core, 'index.ts'), `
    import { validateToolArguments as validate } from '@earendil-works/pi-ai';
    export { validateToolArguments } from '@earendil-works/pi-ai';
    import { CodemodeSandbox, renderDeclarations, type CodemodeTool } from '@earendil-works/pi-codemode';
    const codemode = await import('@earendil-works/pi-codemode');
    const { validateToolArguments } = await import('@earendil-works/pi-ai');
  `);
  writeFileSync(join(root, 'packages/ext-example/src/helper.ts'), 'export const value = 1;');
  assert.deepEqual(checkExtensionBoundaries(root), []);
});

const forbidden = [
  ['external package', "import { x } from '@aimo/contracts';", 'allow-list'],
  ['node built-in', "import fs from 'node:fs';", 'allow-list'],
  ['type-only external', "import type { Principal } from '@aimo/contracts';", 'allow-list'],
  ['type-only import expression', "type Foreign = import('@aimo/contracts').Principal;", 'allow-list'],
  ['cross extension', "import { x } from '@aimo/ext-other';", 'between extension'],
  ['core internals', "import type { X } from '@aimo/ext-aimo-core/src/internal.js';", 'between extension'],
  ['relative escape', "import '../../host-api/src/index.js';", 'escapes'],
  ['relative re-export escape', "export * from '../../ext-other/src/index.js';", 'escapes'],
  ['relative dynamic escape', "await import('../../ext-other/src/index.js');", 'escapes'],
  ['absolute import', "import '/path/to/aimo/dc-b/packages/host-api/src/index.ts';", 'allow-list'],
  ['package alias', "import '#private';", 'allow-list'],
  ['host-api subpath', "import '@aimo/host-api/private';", 'allow-list'],
  ['durable subpath', "import type { X } from '@earendil-works/pi-durable/env';", 'allow-list'],
  ['durable harness lifecycle', "import { Harness } from '@earendil-works/pi-durable';", 'Harness'],
  ['durable aliased value', "import { createRegistry as defineTool } from '@earendil-works/pi-durable';", 'createRegistry'],
  ['durable mixed types/values', "import { type Extension, Harness } from '@earendil-works/pi-durable';", 'Harness'],
  ['durable default', "import defineTool from '@earendil-works/pi-durable';", 'value import'],
  ['durable namespace', "import * as Pi from '@earendil-works/pi-durable';", 'value import'],
  ['durable side effect', "import '@earendil-works/pi-durable';", 'value import'],
  ['durable namespace re-export', "export * as Pi from '@earendil-works/pi-durable';", 'value import'],
  ['durable star re-export', "export * from '@earendil-works/pi-durable';", 'value import'],
  ['durable named re-export', "export { Harness as Tool } from '@earendil-works/pi-durable';", 'Harness'],
  ['durable dynamic forbidden binding', "const { Harness } = await import('@earendil-works/pi-durable');", 'Harness'],
  ['durable dynamic namespace', "const Pi = await import('@earendil-works/pi-durable');", 'value import'],
  ['durable dynamic rest binding', "const { defineTool, ...Pi } = await import('@earendil-works/pi-durable');", 'value import'],
  ['dynamic external', "const x = await import('@aimo/cloud');", 'allow-list'],
  ['dynamic template external', 'await import(`@aimo/cloud`);', 'allow-list'],
  ['computed dynamic', 'await import(moduleName);', 'computed'],
  ['interpolated dynamic', 'await import(`@aimo/${name}`);', 'computed'],
  ['optional Pi AI', "import { validateToolArguments } from '@earendil-works/pi-ai';", 'allow-list'],
  ['optional codemode', "import { CodemodeSandbox } from '@earendil-works/pi-codemode';", 'allow-list'],
  ['optional type-only codemode', "import type { CodemodeTool } from '@earendil-works/pi-codemode';", 'allow-list'],
  ['require external', "const x = require('@aimo/cloud');", 'allow-list'],
  ['import equals', "import Pi = require('@earendil-works/pi-durable');", 'value import'],
  ['invalid syntax', 'import { from;', 'cannot parse'],
];

for (const [name, source, reason] of forbidden) test(`P18: rejects ${name}`, t => {
  const { root } = fixture(t, source);
  const failures = checkExtensionBoundaries(root);
  assert.equal(failures.length, 1, failures.join('\n'));
  assert.match(failures[0], new RegExp(reason));
  assert.match(failures[0], /packages\/ext-example\/src\/index.ts/);
});

for (const source of [
  "import { Type } from '@earendil-works/pi-ai';",
  "import { validateToolArguments, stream } from '@earendil-works/pi-ai';",
  "import type { Tool } from '@earendil-works/pi-ai';",
  "export * from '@earendil-works/pi-ai';",
  "import { CodemodeSandbox } from '@earendil-works/pi-codemode/private';",
]) test(`P18: core exceptions remain narrow: ${source}`, t => {
  const { root } = fixture(t, source, 'ext-aimo-core');
  assert.equal(checkExtensionBoundaries(root).length, 1);
});

test('P18: relative imports cannot enter local node_modules', t => {
  const { root } = fixture(t, "import '../node_modules/forbidden/index.js';");
  assert.match(checkExtensionBoundaries(root)[0], /bypasses/);
});

test('P18: production imports cannot bypass the checker through excluded test or generated files', t => {
  const { root, file } = fixture(t, 'export {};');
  for (const path of ['../test/helper.js', '../fixtures/helper.js', '../dist/helper.js', './helper.test.js']) {
    writeFileSync(file, `import '${path}';`);
    assert.match(checkExtensionBoundaries(root)[0], /bypasses/, path);
  }
});

test('P18: symlinks cannot route local imports outside the package', t => {
  const { root, packageRoot } = fixture(t, "import './linked/index.js';");
  const outside = join(root, 'private');
  mkdirSync(outside);
  symlinkSync(outside, join(packageRoot, 'src/linked'));
  assert.match(checkExtensionBoundaries(root).join('\n'), /escapes/);
  assert.match(checkExtensionBoundaries(root).join('\n'), /symlink/);
});

test('P18: extension package symlinks are refused', t => {
  const { root } = fixture(t, 'export {};');
  symlinkSync(join(root, 'packages/ext-example'), join(root, 'packages/ext-linked'));
  assert.match(checkExtensionBoundaries(root).join('\n'), /package must not be a symlink/);
});

test('P18: scans nested production TS/JS variants and permits in-package parent imports', t => {
  const { root, packageRoot } = fixture(t, "import '../helper.js';", 'ext-example', 'src/nested/index.mts');
  writeFileSync(join(packageRoot, 'src/helper.js'), 'export {};');
  for (const extension of ['ts', 'tsx', 'cts', 'mts', 'js', 'jsx', 'cjs', 'mjs']) {
    writeFileSync(join(packageRoot, `src/nested/bad.${extension}`), "export { x } from '@aimo/cloud';");
  }
  assert.equal(checkExtensionBoundaries(root).length, 8);
});

test('P18: test and generated directories do not participate in the production boundary', t => {
  const { root, packageRoot } = fixture(t, 'export {};');
  for (const directory of ['test', 'tests', 'fixtures', 'dist', 'node_modules']) {
    mkdirSync(join(packageRoot, directory));
    writeFileSync(join(packageRoot, directory, 'index.ts'), "import 'node:test';");
  }
  assert.deepEqual(checkExtensionBoundaries(root), []);
});

test('P18: deterministic generated imports preserve the value allow-list across syntax forms', t => {
  const { root, file } = fixture(t, 'export {};');
  const allowed = new Set(['defineTool', 'defineDoc', 'CompactionTask', 'GenerationTask', 'ToolTask', 'configure', 'UsageDoc']);
  fc.assert(fc.property(
    fc.constantFrom(...allowed, 'Harness', 'MemoryStorage', 'createRegistry', 'AgentDoc'),
    fc.constantFrom('import', 'export', 'dynamic'),
    fc.boolean(),
    (name, form, typeOnly) => {
      const source = form === 'dynamic'
        ? `const { ${name}: alias } = await import('@earendil-works/pi-durable');`
        : `${form} ${typeOnly ? 'type ' : ''}{ ${name} as alias } from '@earendil-works/pi-durable';`;
      writeFileSync(file, source);
      const expected = allowed.has(name) || (typeOnly && form !== 'dynamic');
      assert.equal(checkExtensionBoundaries(root).length === 0, expected, source);
    },
  ), { seed: 180304, numRuns: 100 });
});

test('P18: CLI names violations and exits nonzero, and succeeds on a clean fixture', t => {
  const { root, file } = fixture(t, "import { Harness } from '@earendil-works/pi-durable';");
  const checker = resolve(import.meta.dirname, '../check-extension-boundaries.mjs');
  const rejected = spawnSync(process.execPath, [checker, root], { encoding: 'utf8' });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /^FAIL: Extension import boundaries/m);
  assert.match(rejected.stderr, /index.ts:1.*pi-durable.*Harness/);
  writeFileSync(file, "import { defineTool } from '@earendil-works/pi-durable';");
  const clean = spawnSync(process.execPath, [checker, root], { encoding: 'utf8' });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /passed/);
});

for (const area of ['src', 'test']) for (const source of [
  "import type { Harness } from '@earendil-works/pi-durable';",
  "await import('@earendil-works/chord/context');",
  "const x = require('../../../packages/host-api/node_modules/@earendil-works/pi-ai/dist/models.js');",
  "await import('../../../node_modules/@earendil-works/pi-coding-agent/dist/index.js');",
  "await import('../../../node_modules/unrelated/index.js');",
]) test(`D2 rejects cloud ${area} import ${source}`, t => {
  const { root } = fixture(t, "import type { HostApi } from '@aimo/host-api';");
  const directory = join(root, 'apps/cloud', area);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'durable-boundary.test.ts'), source);
  assert.match(checkExtensionBoundaries(root).join('\n'), /Pi 1.1.0 belongs/);
});

test('D2 allows the legacy cloud Pi AI and Durable host port', t => {
  const { root } = fixture(t, "import type { HostApi } from '@aimo/host-api';");
  const directory = join(root, 'apps/cloud/src');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'legacy.ts'), "import type { Model } from '@earendil-works/pi-ai'; import { startExecutionRuntime } from '@aimo/durable-host';");
  assert.deepEqual(checkExtensionBoundaries(root), []);
});

for (const source of [
  "import { fixture } from '../../../apps/cloud/test/fixture.js';",
  "export type { Store } from '../../../apps/cloud/src/store.js';",
  "await import('@aimo/cloud');",
]) test(`D2 rejects application imports in package tests: ${source}`, t => {
  const { root, packageRoot } = fixture(t, 'export {};');
  mkdirSync(join(packageRoot, 'test'));
  writeFileSync(join(packageRoot, 'test/boundary.test.ts'), source);
  assert.match(checkExtensionBoundaries(root).join('\n'), /package tests must not import applications/);
});

for (const source of [
  "import { createModels } from '@earendil-works/pi-ai/models';",
  "await import('@earendil-works/pi-ai/providers/faux');",
  "import { createModelRuntime } from '@earendil-works/pi-coding-agent';",
  "await import('@earendil-works/pi-coding-agent/client');",
]) test(`D2 allows public Pi imports in cloud: ${source}`, t => {
  const { root } = fixture(t, 'export {};');
  const directory = join(root, 'apps/cloud/src'); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'runtime.ts'), source);
  assert.deepEqual(checkExtensionBoundaries(root), []);
});
