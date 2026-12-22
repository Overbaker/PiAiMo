// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { selectSpecs } from '../e2e-affected.mjs';

const specs = ['design-canvas', 'design-canvas-shell', 'design-canvas-tools', 'design-canvas-history', 'durable-conversation', 'experience-libraries', 'workflow-validation'];
const helpers = { 'canvas-helpers': ['design-canvas', 'design-canvas-tools'] };
const pick = (...paths) => selectSpecs(paths, specs, helpers).specs;

test('docs, unit tests, .NET and openspec changes select no browser specs', () => {
  assert.deepEqual(pick('docs/a.md', 'apps/cloud/test/x.test.ts', 'AiMo.Core/X.cs', 'openspec/changes/a/tasks.md'), []);
});

test('a mapped canvas file selects its spec plus the core journeys', () => {
  assert.deepEqual(pick('apps/web/src/design-canvas/canvas-tools.ts'), ['design-canvas', 'design-canvas-shell', 'design-canvas-tools']);
});

test('a changed spec runs itself and a helper runs the specs that import it', () => {
  assert.deepEqual(pick('tests/e2e/workflow-validation.spec.ts'), ['workflow-validation']);
  assert.deepEqual(pick('tests/e2e/canvas-helpers.ts'), ['design-canvas', 'design-canvas-tools']);
});

test('shared runtime, contracts, the e2e server and unknown paths fall back to the full suite', () => {
  for (const path of ['apps/web/src/design-canvas/controller.ts', 'apps/cloud/src/http.ts', 'packages/contracts/src/index.ts', 'tests/e2e/server.ts', 'package-lock.json', 'some-new-dir/file.ts']) {
    assert.equal(pick(path), '*', path);
  }
});

test('an unmapped source file still runs the core journeys', () => {
  assert.deepEqual(pick('apps/cloud/src/route-comparison.ts'), ['design-canvas', 'design-canvas-shell']);
});

test('project folder UI, Connector and native helper changes include authorization and language journeys', () => {
  const related = ['project-folder-authorization', 'local-agent-scope', 'task-delivery-profile', 'interface-language-en'];
  for (const path of ['apps/web/src/design-canvas/project-folder-access.ts', 'apps/connector/src/local-agent/folder-authorization.ts', 'AiMo.FolderAccess/Program.cs']) {
    const selected = selectSpecs([path], [...specs, ...related], helpers).specs;
    assert.ok(Array.isArray(selected), path);
    for (const name of related) assert.ok(selected.includes(name), `${path}: ${name}`);
  }
});
