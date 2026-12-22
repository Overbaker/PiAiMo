// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { loadBundle } from '../src/pi.js';
import { publishedSkillBundle } from '../src/durable/skill-index.js';
import { skillIndex, renderCoreSections, PromptContextDoc, aimoDocuments } from '../../../packages/ext-aimo-core/src/index.js';

test('every skill and resource path advertised by the Durable index exists in the published bundle', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-skill-paths-'));
  try {
    const root = resolve(import.meta.dirname, '../../..');
    execFileSync(process.execPath, [join(root, 'scripts/build-cloud-skills.mjs'), directory], { cwd: root });
    const bundle = loadBundle(join(directory, 'manifest.json'));
    const published = publishedSkillBundle(bundle);
    const context = PromptContextDoc.definition.initial();
    context.skillBundle = published;
    const section = renderCoreSections({ identity: { tenant: 'tenant', principalId: 'parent', projectId: 'project', conversationId: 'conversation' },
      context, snapshot: aimoDocuments['aimo.snapshot'].definition.initial(), createdTargets: { targets: [] },
      scope: { revision: 0, entries: [] }, unresolved: { executions: [] } }).find(section => section.key === 'aimo.skill_index')!;
    const index = section.pages[0]!.content.trim().split('\n').map(line => JSON.parse(line));
    const rootPath = `/aimo/skills/${published.bundleHash}/`;
    const paths = index.flatMap(skill => [skill.path, ...(skill.resources ?? []).map((resource: { path: string }) => resource.path)]);
    assert.equal(paths.length, bundle.manifest.skills.length + (bundle.manifest.resources ?? []).length);
    assert.ok(paths.includes(rootPath + 'aimo-design/references/modeling.md'));
    assert.ok(!paths.some(path => path.includes('/resources/')));
    for (const path of paths) {
      const relative = path.slice(rootPath.length);
      assert.ok(Object.hasOwn(bundle.contents, relative), path);
      assert.equal(readFileSync(join(directory, relative), 'utf8'), bundle.contents[relative]);
    }
    const forged = structuredClone(published);
    forged.skills[0]!.resources = [{ name: 'escape', path: rootPath + 'aimo/../secret' }, { name: 'outside', path: '/project/secret' }];
    assert.deepEqual(skillIndex(forged, false)[0]!.resources, []);
    const broken = { ...bundle, contents: { ...bundle.contents } };
    delete broken.contents['aimo-design/references/modeling.md'];
    assert.throws(() => publishedSkillBundle(broken), /missing.*references\/modeling.md/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
