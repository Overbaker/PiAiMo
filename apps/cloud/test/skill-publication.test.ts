// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, cpSync, mkdirSync, symlinkSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { loadBundle } from '../src/pi.js';
import { publishedSkills } from '../src/workspace/skills.js';
import { resolveSkillResource, readRegisteredSkill, renderSkillList, skillDigestMessage } from '../../../packages/agent-orchestrator/src/pi/runner.js';

const repository = resolve(import.meta.dirname, '../../..');

const random = (() => { let seed = 617; return () => (seed = seed * 16807 % 2147483647) / 2147483647; })();
function publication(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-publication-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [join(repository, 'scripts/build-cloud-skills.mjs'), dir], { cwd: repository });
  return publishedSkills(loadBundle(join(dir, 'manifest.json')));
}
test('published resources: seeded separators, casing and traversal resolve identically for parent and worker', async t => {
  const skills = publication(t);
  for (const skill of skills) for (const resource of skill.resources ?? []) {
    assert.equal(resolveSkillResource(skill.resources!, resource.name).resource?.name, resource.name);
    for (let i = 0; i < 20; i++) {
      const separator = random() < .5 ? '/' : '\\';
      const input = 'references' + separator + resource.name.replaceAll('/', separator) + '.md';
      assert.deepEqual(resolveSkillResource(skill.resources!, input), { code: 'skill_resource_name_required', canonicalResource: resource.name });
      assert.equal((await readRegisteredSkill(skills, undefined, skill.name, input)).code, 'skill_resource_name_required');
      for (const bad of ['../' + input, input.toUpperCase(), resource.name + '/../../secret']) assert.equal(resolveSkillResource(skill.resources!, bad).code, 'skill_resource_unavailable');
    }
  }
});
test('single registry lists namespaced project skills and hashes sandbox reads', async t => {
  const skills = publication(t); let readPath = '';
  const workspace = { skills: [{ name: 'openspec-propose', description: 'Plan', filePath: '/project/.pi/skills/propose/SKILL.md' }], readText: async (path: string) => { readPath = path; return 'project body'; } };
  const prompt = renderSkillList(skills, workspace.skills);
  assert.equal(prompt.match(/Registered skills/g)?.length, 1); assert.match(prompt, /project:openspec-propose/); assert.doesNotMatch(prompt, /available_skills/);
  const result = await readRegisteredSkill(skills, workspace, 'project:openspec-propose');
  assert.equal(result.content, 'project body'); assert.match(result.contentHash!, /^sha256:[a-f0-9]{64}$/); assert.equal(readPath, workspace.skills[0]!.filePath);
});
test('trimmed publication has redirect stubs, reviewed digests and conditional recipes', async t => {
  const skills = publication(t);
  for (const skill of skills) { assert.ok(skill.digest); assert.ok(Buffer.byteLength(skill.digest!) <= 1024); assert.doesNotMatch(skill.content, /## Cloud runtime binding|## Rhino or Grasshopper/); }
  assert.match(skills.find(s => s.name === 'aimo')!.content, /redirect/i);
  assert.match(skills.find(s => s.name === 'aimo-gh-composer')!.content, /redirect/i);
  for (const skill of skills.filter(s => s.name.startsWith('recipe-'))) {
    assert.ok(skill.requires?.some(r => r.name === 'gh_export_snapshot'));
    for (let i = 0; i < 40; i++) {
      const omitted = Math.floor(random() * skill.requires!.length);
      const catalog = { catalogHash: 'hash-' + i, operations: skill.requires!.filter((_, index) => index !== omitted) };
      const result = await readRegisteredSkill(skills, undefined, skill.name, undefined, catalog);
      assert.equal(result.applicable, false); assert.deepEqual(result.missing, [skill.requires![omitted]]); assert.equal(result.catalogHash, catalog.catalogHash);
    }
    assert.equal((await readRegisteredSkill(skills, undefined, skill.name, undefined, { catalogHash: 'complete', operations: skill.requires! })).applicable, true);
  }
});
test('digest epochs are bounded, most recent first, and restart/failed compaction safe', () => {
  for (let n = 0; n < 100; n++) {
    const reads = Array.from({ length: 1 + Math.floor(random() * 64) }, (_, i) => ({ name: i % 4 ? 'method-' + i : 'project:method-' + i, contentHash: 'sha256:' + 'a'.repeat(64), digest: '规则'.repeat(170) }));
    const previous = [{ epoch: 'old' }];
    assert.equal(skillDigestMessage(undefined, reads, previous), undefined);
    const message = skillDigestMessage('new', reads, previous)!;
    assert.ok(Buffer.byteLength(JSON.stringify(message)) <= 16384);
    assert.equal(message.skills[0]!.name, reads.at(-1)!.name);
    assert.ok(message.skills.filter(s => s.name.startsWith('project:')).every(s => !s.digest && s.read));
    assert.equal(skillDigestMessage('new', reads, [...previous, message]), undefined);
  }
});

test('build rejects broken resource links in an isolated source tree', t => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-link-build-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Copy only publication inputs: the source checkout is never mutated by a test.
  const repo = repository;
  cpSync(join(repo, 'skills'), join(dir, 'skills'), { recursive: true });
  mkdirSync(join(dir, 'scripts'));
  for (const script of ['build-cloud-skills.mjs', 'cloud-skill-content.mjs']) cpSync(join(repo, 'scripts', script), join(dir, 'scripts', script));
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
  appendFileSync(join(dir, 'skills/aimo-design/CLOUD.md'), '\n[broken](references/not-published.md)\n');
  assert.throws(() => execFileSync(process.execPath, [join(dir, 'scripts/build-cloud-skills.mjs')], { stdio: 'pipe' }), /Unresolved published skill resource/);
});
