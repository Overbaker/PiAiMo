// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ExtensionGateStore, ExtensionSettingsFile, gateHashes, type GateInputs } from '@aimo/durable-host';
import type { HostApi } from '@aimo/host-api';
import type { DurableAdmission, DurableCompositionPort } from '../src/durable/ports.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { gatedMemoryProfiles } from '../src/durable/memory-profiles.js';

const inputs: GateInputs = { coreVersion: '0.1.0', runtimePins: { 'pi-ai': '1.1.0', 'pi-durable': '1.1.0', 'pi-codemode': '1.1.0' }, fixtureSet: 'phase2-memory-v1', configuration: { model: 'faux' } };
const names = ['aimo-core', 'aimo-knowledge', 'aimo-experience'];
const admission = { context: { tenant: 'project', projectId: 'project', principalId: 'owner', conversationId: 'conversation' }, extensions: names } as DurableAdmission;
const results = { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: true };

test('memory settings pin both packages and keep core-only defaults; missing, failed and stale gates prevent placement', async () => {
  const directory = await mkdtemp(join(import.meta.dirname, '.memory-gates-'));
  const path = join(directory, 'extensions.json'), gates = new ExtensionGateStore(join(directory, 'gates'));
  const config = JSON.parse(await readFile(resolve(import.meta.dirname, '../../../deploy/workbench/extensions.example.json'), 'utf8'));
  try {
    await writeFile(path, JSON.stringify(config));
    const settings = await ExtensionSettingsFile.open({ path, gates, gateInputs: inputs, load: entry => loadDurableExtension(entry, {} as HostApi) });
    assert.deepEqual(settings.defaultProfile, ['aimo-core']);
    assert.deepEqual(new Set(settings.registry.installed.map(entry => entry.manifest.name)), new Set([...names, 'advisory-sidecar', 'workers', 'design-workflows']));
    for (const entry of settings.registry.installed.filter(entry => names.includes(entry.manifest.name) && entry.manifest.name !== 'aimo-core')) assert.equal(entry.documents?.length, 1);
    const coreTools = settings.registry.resolve(['aimo-core']).flatMap(ext => ext.tools?.map(tool => tool.name) ?? []);
    assert.equal(coreTools.includes('aimo_knowledge'), false); assert.equal(coreTools.includes('aimo_experience'), false);
    const placement = { ...config, defaultProfile: names };
    await writeFile(path, JSON.stringify(placement));
    await assert.rejects(settings.reloadDefaultProfile(), /Missing/);
    const manifests = settings.registry.installed.map(entry => entry.manifest);
    for (const manifest of manifests.filter(m => m.name !== 'aimo-core')) await gates.write({ ...manifest, hashes: gateHashes(inputs), results });
    await settings.reloadDefaultProfile(); assert.deepEqual(settings.defaultProfile, names);
    for (const manifest of manifests.filter(m => names.includes(m.name) && m.name !== 'aimo-core')) {
      await gates.write({ ...manifest, hashes: gateHashes({ ...inputs, configuration: { model: 'changed' } }), results });
      await assert.rejects(settings.reloadDefaultProfile(), /Invalid/);
      await gates.write({ ...manifest, hashes: gateHashes(inputs), results: { ...results, parityPassed: false } });
      await assert.rejects(settings.reloadDefaultProfile(), /Invalid/);
      await gates.write({ ...manifest, hashes: gateHashes(inputs), results });
    }
    await settings.reloadDefaultProfile();
    const selected = settings.registry.resolve(names).flatMap(ext => ext.tools?.map(tool => tool.name) ?? []);
    assert.ok(selected.includes('aimo_knowledge')); assert.ok(selected.includes('aimo_experience'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('project, fork and live conversation selections require gate records even when defaults remain core-only', async () => {
  const directory = await mkdtemp(join(import.meta.dirname, '.memory-profile-'));
  const gates = new ExtensionGateStore(directory);
  const config = JSON.parse(await readFile(resolve(import.meta.dirname, '../../../deploy/workbench/extensions.example.json'), 'utf8'));
  const manifests = config.installed.map((entry: any) => entry.manifest);
  let calls = 0;
  const composition: DurableCompositionPort = {
    validateProfile(profile) { assert.ok(profile[0] === 'aimo-core'); },
    async create() { calls++; return '1'; }, async configure(_id, request) { calls++; return { revision: 1, extensions: [...request.extensions] }; },
    async profile() { return { revision: 0, extensions: ['aimo-core'] }; }, async reset() {},
  };
  try {
    const closed = await gatedMemoryProfiles(composition, manifests, gates, inputs, () => ['aimo-core']);
    assert.throws(() => closed.validateProfile(names), /unapproved/);
    await assert.rejects(closed.create(admission), /unapproved/);
    await assert.rejects(closed.create({ ...admission, extensions: undefined, fork: { durableId: '1', extensions: names } }), /unapproved/);
    await assert.rejects(closed.configure('1', { expectedRevision: 0, extensions: names }), /unapproved/);
    assert.equal(calls, 0);
    for (const manifest of manifests.filter((m: any) => m.name !== 'aimo-core')) await gates.write({ ...manifest, hashes: gateHashes(inputs), results });
    const opened = await gatedMemoryProfiles(composition, manifests, gates, inputs, () => ['aimo-core']);
    opened.validateProfile(names); assert.equal(await opened.create(admission), '1'); await opened.configure('1', { expectedRevision: 0, extensions: names }); assert.equal(calls, 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
