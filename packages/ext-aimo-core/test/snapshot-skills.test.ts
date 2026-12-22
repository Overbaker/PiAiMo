// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { skillIndex, renderCoreSections, aimoDocuments, PromptContextDoc, type PublishedSkillBundle } from '../src/index.js';
import { identity, openCore, withDirectory } from './helpers.js';

const root = resolve(import.meta.dirname, '../../..');
function build(output: string, formalSpecs = false) {
  execFileSync(process.execPath, [join(root, 'scripts/build-cloud-skills.mjs'), output, ...(formalSpecs ? ['--formal-specs'] : [])], { cwd: root });
}

it('P11: publication is content addressed, preserves legacy outputs and includes native file resources', () => withDirectory(async directory => {
  const first = join(directory, 'first');
  const second = join(directory, 'second');
  build(first);
  build(second);
  const manifestText = await readFile(join(first, 'agent-skills', 'manifest.json'), 'utf8');
  assert.equal(await readFile(join(second, 'agent-skills', 'manifest.json'), 'utf8'), manifestText);
  assert.equal(await readFile(join(second, 'manifest.json'), 'utf8'), await readFile(join(first, 'manifest.json'), 'utf8'));
  const manifest = JSON.parse(manifestText) as PublishedSkillBundle;
  assert.match(manifest.bundleHash, /^[a-f0-9]{64}$/);
  assert.equal(manifest.skills.length, 7);
  assert.equal(skillIndex(manifest, false).length, 7);
  assert.ok(!manifest.skills.some(skill => /openspec/i.test(skill.name)));
  const published = join(first, 'agent-skills', manifest.bundleHash);
  for (const skill of manifest.skills) {
    assert.ok(skill.path.startsWith(`/aimo/skills/${manifest.bundleHash}/`));
    const source = await readFile(join(published, skill.path.slice(`/aimo/skills/${manifest.bundleHash}/`.length)), 'utf8');
    assert.match(source, /^---\nname: /);
    assert.match(source, /\ndescription: /);
    assert.doesNotMatch(source, /aimo_read_skill|aimo_discover|aimo_inspect_target|aimo_visual_review|aimo_run_code/);
  }
  assert.match(await readFile(join(published, 'aimo-rhino-executor/SKILL.md'), 'utf8'), /^## Testing in a separate document first \(optional\)$/m);
  assert.match(await readFile(join(published, 'aimo-gh-executor/SKILL.md'), 'utf8'), /^## Testing in a separate definition first \(optional\)$/m);
  const design = await readFile(join(published, 'aimo-design/SKILL.md'), 'utf8');
  assert.match(design, /\]\(references\/intent.md\)/);
  assert.doesNotMatch(design, /aimo_read_skill/);
  assert.match(await readFile(join(published, 'aimo-design/references/hybrid-modeling/index.md'), 'utf8'), /hybrid|Hybrid/);
  assert.match(await readFile(join(first, 'aimo-design/SKILL.md'), 'utf8'), /aimo_read_skill/);
  const runtime = await openCore(undefined, () => new NodeExecutionEnv({ cwd: published }));
  try {
    const result = await runtime.call('read', { path: 'aimo-design/SKILL.md' });
    assert.equal(result.isError, false);
    assert.ok(result.content.some(block => block.type === 'text' && block.text.includes('aimo_execute')));
    assert.equal((await runtime.call('read', { path: 'aimo-design/references/intent.md' })).isError, false);
  } finally { await runtime.close(); }
}));

it('P11: OpenSpec publication and advertising require formalSpecs; invalid bundle paths are excluded', () => withDirectory(async directory => {
  build(directory, true);
  const bundle = JSON.parse(await readFile(join(directory, 'agent-skills/manifest.json'), 'utf8')) as PublishedSkillBundle;
  assert.ok(bundle.skills.some(skill => skill.name.startsWith('openspec-')));
  assert.ok(skillIndex(bundle, true).some(skill => skill.name.startsWith('openspec-')));
  assert.ok(!skillIndex(bundle, false).some(skill => skill.name.startsWith('openspec-')));
  const skill = bundle.skills.find(skill => skill.name.startsWith('openspec-'))!;
  assert.match(await readFile(join(directory, 'agent-skills', bundle.bundleHash, skill.name, 'SKILL.md'), 'utf8'), /OpenSpec/);
  for (const formalSpecs of [false, true]) {
    const context = PromptContextDoc.definition.initial();
    context.workspace.formalSpecs = formalSpecs;
    context.skillBundle = { ...bundle, skills: [bundle.skills[0]!, skill] };
    const sections = renderCoreSections({
      identity, context, snapshot: aimoDocuments['aimo.snapshot'].definition.initial(),
      createdTargets: { targets: [] }, scope: { revision: 0, entries: [] }, unresolved: { executions: [] },
    });
    const index = sections.find(section => section.key === 'aimo.skill_index')!;
    assert.equal(index.body.includes(skill.name), formalSpecs);
    assert.equal(index.pages[0]!.content.includes(skill.name), formalSpecs);
  }
  const forged = { ...bundle, skills: [
    { name: 'outside', description: 'outside', path: '/project/SKILL.md' },
    { name: 'traversal', description: 'outside', path: `/aimo/skills/${bundle.bundleHash}/../secret/SKILL.md` },
    { name: 'spec', description: 'formal', path: `/aimo/skills/${bundle.bundleHash}/spec/SKILL.md`, formalSpecs: true },
  ] };
  assert.deepEqual(skillIndex(forged, false), []);
  assert.equal(skillIndex(forged, true).length, 1);
}));
