// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { ExtensionRegistry, parseManifest, validateRegistry } from '../src/composition/index.js';
import { installed } from './composition-helpers.js';

it('P14: whole-registry precedence is independent of installation permutation', () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 20 }), { minLength: 1, maxLength: 8 }), fc.integer(), (orders, seed) => {
    const entries = [installed('aimo-core', 0), ...orders.map((order, index) => installed(`ext-${index}`, order))];
    const shuffled = fc.sample(fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }), { seed, numRuns: 1 })[0]!;
    const sorted = validateRegistry(entries).map(entry => entry.manifest.name);
    assert.deepEqual(validateRegistry(shuffled).map(entry => entry.manifest.name), sorted);
    const registry = new ExtensionRegistry(shuffled);
    assert.deepEqual(registry.reader.snapshot().installed().map(extension => extension.name), ['coding-tools', ...sorted]);
  }), { seed: 20261007, numRuns: 80 });
});

it('P14: generated undeclared collisions always fail; declared later overrides win', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 50 }), fc.boolean(), (order, sections) => {
    const core = installed('aimo-core', 0);
    const kind = sections ? 'sections' : 'tools';
    const key = sections ? core.extension.sections![0]!.key : core.extension.tools![0]!.name;
    const extension = installed('optional', order, {}, { [kind]: core.extension[kind] });
    assert.throws(() => validateRegistry([extension, core]), /Undeclared/);
    const override = { ...extension, manifest: { ...extension.manifest, overrides: { [kind]: [key] } } };
    assert.deepEqual(validateRegistry([override, core]).map(entry => entry.manifest.name), ['aimo-core', 'optional']);
  }), { seed: 1414, numRuns: 80 });
});

it('P14: rejects unknown/cross-optional dependencies, duplicate names, misplaced overrides and invalid manifests', () => {
  const core = installed('aimo-core', 0);
  const optional = installed('optional', 10);
  for (const dependency of ['unknown', 'optional']) {
    const invalid = { ...installed('other', 20), manifest: { name: 'other', version: '1.0.0', order: 20, dependsOn: [dependency] } };
    assert.throws(() => validateRegistry([core, optional, invalid as never]), /dependency/);
  }
  assert.throws(() => validateRegistry([core, optional, optional]), /Duplicate/);
  assert.throws(() => validateRegistry([core, installed('before', -1)]), /sort first/);
  assert.throws(() => validateRegistry([core, installed('override', 10, { overrides: { tools: ['missing'] } })]), /earlier/);
  assert.throws(() => validateRegistry([core, { ...optional, manifest: { ...optional.manifest, name: 'different' } }]), /mismatch/);
  assert.throws(() => parseManifest({ name: '../escape', version: '1.0.0', order: 0 }), /name/);
  assert.throws(() => parseManifest({ name: 'okay', version: '^1.0.0', order: 0 }), /exact/);
  assert.throws(() => parseManifest({ name: 'okay', version: '1.0.0', order: 0.5 }), /integer/);
  assert.throws(() => parseManifest({ name: 'okay', version: '1.0.0', order: 0, continues: ['1.0.0'] }), /continues/);
});

it('P14: profile validation respects explicit order, core, approved names and override targets', () => {
  const core = installed('aimo-core', 0);
  const first = installed('first', 10);
  const override = installed('override', 20, { overrides: { tools: ['first_tool'] } }, { tools: first.extension.tools });
  const registry = new ExtensionRegistry([override, core, first]);
  assert.deepEqual(registry.resolve(['aimo-core', 'first', 'override']).map(extension => extension.name), ['coding-tools', 'aimo-core', 'first', 'override']);
  assert.throws(() => registry.resolve(['aimo-core', 'override', 'first']), /earlier/);
  assert.throws(() => registry.resolve(['first', 'aimo-core']), /first/);
  assert.throws(() => registry.resolve(['aimo-core', 'unapproved']), /unapproved/);
  assert.throws(() => registry.resolve(['aimo-core', 'first', 'first']), /unique/);
});
