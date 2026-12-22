// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadBundle } from '../../apps/cloud/src/pi.js';

test('published Cloud skills retain domain code contracts with explicit origins and no local CLI policy', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-skill-publication-'));
  try {
    execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', directory], { cwd: resolve(import.meta.dirname, '../..') });
    const bundle = loadBundle(join(directory, 'manifest.json'));
    assert.equal(bundle.manifest.skills.length, 7);
    assert.equal(bundle.manifest.resources?.length, 14);
    const text = Object.values(bundle.contents).join('\n');
    assert.doesNotMatch(text, /aimo-router-client|aimo_router_client|--pipe-user|```bash|```powershell|never retry with a\s+mutated script|targetHandle/);
    assert.match(text, /public override ScriptReturnValue Main/);
    assert.match(text, /public override void SolveInstance/);
    assert.match(text, /Bake\(geometry/); assert.match(text, /GetTree<T>/);
    assert.doesNotMatch(text, /## Cloud runtime binding|## Rhino or Grasshopper/);
    assert.ok(bundle.manifest.skills.every(skill => skill.relatedTo.length === 0));
    assert.match(loadBundle().contents['aimo-cloud/SKILL.md']!, /aimo_reconcile/);
    const provenance = JSON.parse(readFileSync(join(directory, 'provenance.json'), 'utf8'));
    for (const entry of provenance.sources) {
      assert.match(entry.sha256, /^[a-f0-9]{64}$/); assert.match(entry.cloudSha256, /^[a-f0-9]{64}$/);
      assert.ok(Array.isArray(entry.includedSections)); assert.ok(entry.cloudSource.endsWith('/CLOUD.md'));
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Rhino-versus-Grasshopper routing remains in local domain skills and appears only once in the Cloud core', () => {
  const root = resolve(import.meta.dirname, '../..');
  const section = (name: string) => {
    const source = readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8');
    const match = /^## Rhino or Grasshopper\r?\n([\s\S]*?)(?=^## )/m.exec(source);
    assert.ok(match, name + ' is missing the routing section');
    return match[1]!.trim();
  };
  const names = ['aimo-design', 'aimo-rhino-executor', 'aimo-gh-executor'];
  const routing = section(names[0]!);
  const [chinese, english, ...rest] = routing.split(/\r?\n\r?\n/);
  assert.equal(rest.length, 0);
  assert.match(chinese!, /^布局、平面、体块、分区、场地和空间划分任务，默认用 Rhino C# 生成几何，并以 aimo_create_program 发布为可调参数程序。.*如需 Grasshopper 可以说明。$/);
  assert.match(english!, /^Layout, floor plan, massing, zoning, site and spatial subdivision tasks default to Rhino C# geometry published through aimo_create_program .*Grasshopper is available on request\.$/);
  for (const name of names.slice(1)) assert.equal(section(name), routing, name + ' routing text drifted');
  const core = loadBundle().contents['aimo-cloud/SKILL.md']!;
  assert.ok(core.includes(`\n\n## Rhino or Grasshopper\n\n${routing}\n`), 'coreSkill must carry the complete bilingual routing section under its own heading');
  assert.equal(core.split(english!).length, 2); assert.equal(core.split(chinese!).length, 2);
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-skill-routing-'));
  try {
    execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', directory], { cwd: root });
    const bundle = loadBundle(join(directory, 'manifest.json'));
    for (const name of names) assert.ok(!bundle.contents[`${name}/SKILL.md`]!.includes(routing), name + ' must not duplicate core routing');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
