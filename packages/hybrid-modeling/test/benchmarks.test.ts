// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyTopology, evaluateGeometry } from '../src/core/index.js';
import { SAMPLES, buildManifest, checkSampleEdit, combined, defaults, sampleProfile, validateManifest, type BenchmarkManifest } from '../src/benchmarks/samples.js';

const committed = JSON.parse(readFileSync(new URL('../benchmarks/architectural-v1/manifest.json', import.meta.url), 'utf8')) as BenchmarkManifest;

test('the versioned manifest is reproduced exactly from the deterministic generators', () => {
  assert.deepEqual(buildManifest(), committed);
  assert.deepEqual(validateManifest(committed), []);
});

test('manifest completeness rules reject missing licence, coverage, provenance and edit data', () => {
  const broken = (f: (m: BenchmarkManifest) => void) => { const m = structuredClone(committed); f(m); return validateManifest(m); };
  assert.ok(broken(m => { m.samples[0].source.license = ''; }).includes('license:' + committed.samples[0].id));
  assert.ok(broken(m => { m.samples = m.samples.filter(s => s.category !== 'landscape-terrain'); }).includes('category_coverage:landscape-terrain'));
  const photo = committed.samples.findIndex(s => s.modality === 'photo');
  assert.ok(broken(m => { m.samples[photo].reference.kind = 'text'; }).includes('photo_provenance:' + committed.samples[photo].id));
  assert.ok(broken(m => { m.samples[1].source.thirdPartyContent = true; }).includes('license:' + committed.samples[1].id), 'third-party input needs attribution');
  assert.ok(broken(m => { m.samples[2].edit.to = m.samples[2].parameters[m.samples[2].edit.parameter].max + 1; }).includes('edit_domain:' + committed.samples[2].id));
  assert.ok(broken(m => { m.samples[3].scale.note = ''; }).includes('scale:' + committed.samples[3].id));
  assert.ok(broken(() => {}).length === 0);
});

test('every sample matches its declared topology, passes its own profile, and its local edit is reachable without moving protected points', () => {
  for (const sample of SAMPLES) {
    const built = sample.build(defaults(sample)), report = classifyTopology(built.parts, built.relations);
    assert.equal(report.errors, 0, sample.id + ' ' + JSON.stringify(report.diagnostics));
    const mesh = combined(built), result = evaluateGeometry(sampleProfile(sample, built), mesh, mesh, sample.id);
    assert.equal(result.passed, true, sample.id + ' ' + JSON.stringify(result.failures));
    const edit = checkSampleEdit(sample);
    assert.ok(edit.probeGap <= edit.tolerance, `${sample.id} probe ${edit.probeGap} > ${edit.tolerance}`);
    assert.ok(edit.protectedGap <= edit.protectedTolerance, `${sample.id} protected ${edit.protectedGap} > ${edit.protectedTolerance}`);
  }
});
