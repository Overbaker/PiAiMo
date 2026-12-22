// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('Rhino source and published skill retain the no-reflection judgement', t => {
  const root = resolve(import.meta.dirname, '../../..');
  const output = mkdtempSync(join(tmpdir(), 'rhino-lane-skill-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', output], { cwd: root });
  const rule = /^- Do not import Grasshopper\/GH_IO namespaces or access Grasshopper through reflection in the Rhino lane; use GH native operations for GH state and the GhCode lane for GH code\.$/m;
  const source = readFileSync(join(root, 'skills/aimo-rhino-executor/SKILL.md'), 'utf8');
  assert.match(source, rule);
  assert.match(readFileSync(join(output, 'aimo-rhino-executor/SKILL.md'), 'utf8'), rule);
  assert.doesNotMatch(source.replace(rule, ''), rule); // negative guard: deleting the rule must fail
});


test('GH preview and colored delivery are separate bullets with the bake side effect explicit', () => {
  const source = readFileSync(new URL('../../../skills/aimo-gh-executor/SKILL.md', import.meta.url), 'utf8');
  assert.match(source, /^- .*preview.*Hidden.*ShowHidden.*$/mi);
  assert.match(source, /^- .*colored deliverables.*capture_viewport.*Baking changes the Rhino document.*$/mi);
});

test('optional scratch-document testing is published in both executor skills and depends on its include line', async t => {
  const root = resolve(import.meta.dirname, '../../..');
  const output = mkdtempSync(join(tmpdir(), 'scratch-test-skill-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', output], { cwd: root });
  const { renderCloudSkill } = await import('../../../scripts/cloud-skill-content.mjs');
  const executors = [
    { name: 'aimo-rhino-executor', heading: 'Testing in a separate document first (optional)', specific: /Never use `new_document` or `open_document`/ },
    { name: 'aimo-gh-executor', heading: 'Testing in a separate definition first (optional)', specific: /Do not bake from a test definition/ },
  ];
  for (const { name, heading, specific } of executors) {
    const source = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
    const published = readFileSync(join(output, name, 'SKILL.md'), 'utf8');
    for (const text of [source, published]) {
      assert.ok(text.includes(`## ${heading}`), `${name} lacks ${heading}`);
      assert.match(text, /nothing is merged back/i);
      assert.match(text, /optional|not a required step/);
      assert.match(text, specific);
    }
    const include = `<!-- include: ${heading} -->`;
    const cloud = readFileSync(join(root, 'skills', name, 'CLOUD.md'), 'utf8');
    assert.ok(cloud.includes(include));
    assert.ok(!renderCloudSkill(source, cloud.replace(include, '')).content.includes(`## ${heading}`)); // negative guard
  }
  assert.match(readFileSync(join(output, 'aimo-rhino-executor/SKILL.md'), 'utf8'), /a disposable test document \(see the optional testing section\) is not a change of target/);
});
