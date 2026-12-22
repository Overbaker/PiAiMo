// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { fixture } from './durable-conversations-fixture.js';
import { skillIndex } from '../../../packages/ext-aimo-core/src/skills.js';

const hash = 'a'.repeat(64);
const bundle = { bundleHash: hash, skills: [
  { name: 'rhino', path: `/aimo/skills/${hash}/rhino/SKILL.md`, description: 'Rhino' },
  { name: 'openspec-apply-change', path: `/aimo/skills/${hash}/openspec-apply-change/SKILL.md`, description: 'Spec' },
] };

test('P11: formalSpecs is false by default, controls the admitted skill index, and requires an administrator', async () => {
  const f = await fixture();
  try {
    assert.equal((await (await f.request('/projects/' + f.project.projectId)).json()).settings.formalSpecs, false);
    await fc.assert(fc.asyncProperty(fc.boolean(), async formalSpecs => {
      const project = f.service.project(f.actor, f.project.projectId);
      const updated = await f.request('/projects/' + f.project.projectId + '/settings', 'PATCH', { approvalMode: 'ask', expectedRevision: project.settings!.revision, formalSpecs });
      assert.equal(updated.status, 200);
      const created = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Design', runtime: 'durable-1' });
      assert.equal(created.runtime, 'durable-1');
      assert.equal(f.admissions.at(-1)!.formalSpecs, formalSpecs);
      assert.equal(skillIndex(bundle, formalSpecs).some(skill => skill.name.startsWith('openspec')), formalSpecs);
    }), { seed: 1111, numRuns: 12 });
    const settings = f.service.project(f.actor, f.project.projectId).settings!;
    const preserve = await f.request('/projects/' + f.project.projectId + '/settings', 'PATCH', { expectedRevision: settings.revision, approvalMode: 'yolo' });
    assert.equal((await preserve.json()).settings.formalSpecs, settings.formalSpecs);
    f.service.store.put('membership', 'foreign:' + f.project.projectId, { principalId: 'foreign', projectId: f.project.projectId, role: 'editor' });
    assert.equal((await f.request('/projects/' + f.project.projectId + '/settings', 'PATCH', { expectedRevision: settings.revision + 1, approvalMode: 'ask', formalSpecs: true }, f.foreign)).status, 403);
  } finally { await f.close(); }
});

test('P15/P16: project profiles store only, preserving existing selections; conversation profile changes use their own revision', async () => {
  const f = await fixture();
  try {
    const original = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Original', runtime: 'durable-1' });
    const before = [...f.calls];
    const path = '/projects/' + f.project.projectId + '/extension-profile';
    const changed = await f.request(path, 'PUT', { expectedRevision: 0, extensions: ['aimo-core', 'optional'] });
    assert.equal(changed.status, 200);
    assert.deepEqual(f.calls, before);
    assert.equal((await f.request(path, 'PUT', { expectedRevision: 0, extensions: ['aimo-core'] })).status, 409);
    const next = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Next', runtime: 'durable-1' });
    assert.deepEqual(next.extensions, ['aimo-core', 'optional']);
    assert.deepEqual((await f.http.durable.read(f.actor, original.conversationId)).extensions, ['aimo-core']);
    assert.equal(f.admissions[1]!.extensions?.[1], 'optional');
    const configured = await f.request('/conversations/' + original.conversationId + '/extensions', 'PUT', { expectedRevision: 0, extensions: ['aimo-core', 'optional'] });
    assert.equal(configured.status, 200);
    assert.deepEqual((await configured.json()).extensions, ['aimo-core', 'optional']);
    assert.equal(f.calls.at(-1), 'configure');
    assert.equal((await f.request('/conversations/' + original.conversationId + '/extensions', 'PUT', { expectedRevision: 0, extensions: ['aimo-core'] })).status, 409);
    assert.equal((await f.request(path, 'PUT', { expectedRevision: 1, extensions: ['aimo-core', 'uninstalled'] })).status, 400);
    f.service.store.put('membership', 'foreign:' + f.project.projectId, { principalId: 'foreign', projectId: f.project.projectId, role: 'editor' });
    assert.equal((await f.request(path, 'PUT', { expectedRevision: 1, extensions: ['aimo-core'] }, f.foreign)).status, 403);
    assert.equal((await f.request('/conversations/' + original.conversationId + '/extensions', 'PUT', { expectedRevision: 1, extensions: ['aimo-core'] }, f.foreign)).status, 403);
    // A historical grant has no role and keeps full project rights, as in the legacy settings check (56 of 57 production memberships).
    f.service.auth.grant('foreign', f.project.projectId);
    assert.equal((await f.request(path, 'PUT', { expectedRevision: 1, extensions: ['aimo-core'] }, f.foreign)).status, 200);
  } finally { await f.close(); }
});
