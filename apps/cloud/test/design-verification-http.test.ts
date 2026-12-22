// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './durable-conversations-fixture.js';
import type { ProjectWorkspace } from '../src/workspace/index.js';
import { DESIGN_SOURCE_SCRIPT } from '../src/design-verification/source-reader.js';

test('published verification and storyboard reads authorize scope and never create runs', async () => {
  const f = await fixture();
  let reads = 0;
  f.service.options.projectWorkspace = { prepare: async () => {}, sandbox: { exec: async (_project: string, argv: string[]) => {
    reads++;
    return argv.includes(DESIGN_SOURCE_SCRIPT)
      ? { exitCode: 0, stdout: Buffer.from(JSON.stringify({ files: [{ path: 'openspec/specs/brief/spec.md', content: '### Requirement: Courtyard\nPreserve the courtyard.' }] })), stderr: Buffer.alloc(0), timedOut: false }
      : { exitCode: 3, stdout: Buffer.alloc(0), stderr: Buffer.from('{"status":"not_found"}\n'), timedOut: false };
  } } } as unknown as ProjectWorkspace;
  try {
    const path = '/projects/' + f.project.projectId;
    const response = await f.request(path + '/design-verification');
    assert.equal(response.status, 200);
    const projection = await response.json() as { coverage: string; readiness: string; issues: { code: string }[] };
    assert.equal(projection.coverage, 'undefined'); assert.equal(projection.readiness, 'unresolved');
    assert.ok(projection.issues.some(issue => issue.code === 'undefined_coverage'));
    const story = await f.request(path + '/design-storyboard'); assert.equal(story.status, 200);
    assert.equal((await story.json() as { available: boolean }).available, false);
    const before = reads;
    assert.equal((await f.request(path + '/design-verification', 'GET', undefined, f.foreign)).status, 403);
    assert.equal(reads, before);
    assert.equal((await f.request(path + '/design-verification?directionId=../outside')).status, 400);
    assert.equal(f.service.store.all('run').length, 0); assert.deepEqual(f.calls, []);
  } finally { await f.close(); }
});

test('workspace absence is an explicit unavailable response, never empty verified coverage', async () => {
  const f = await fixture();
  try {
    const response = await f.request('/projects/' + f.project.projectId + '/design-verification');
    assert.equal(response.status, 503);
    assert.equal((await response.json() as { code: string }).code, 'design_basis_unavailable');
  } finally { await f.close(); }
});
