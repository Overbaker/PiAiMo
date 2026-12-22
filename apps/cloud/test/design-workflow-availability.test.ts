// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 5.5: archived / viewable / runnable projection and the large-native-file archive / external reference policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DesignWorkflowHttp } from '../src/design-workflows/http.js';
import { LARGE_NATIVE_BYTES, fileSourceAvailability, nativeSourcePolicy, readAvailability } from '../src/design-workflows/run-status.js';
import { actor, eventually } from './support/round2.js';
import { workflowFixture } from './support/workflow-fixture.js';

const version = { size: 12, mtime: '2026-09-24T00:00:00.000Z', sha256: 'sha256:' + 'a'.repeat(64) };

test('5.5 native bytes are archived only by explicit capture within capacity; otherwise they stay external references', () => {
  assert.equal(nativeSourcePolicy(1024, true), 'archive');
  assert.equal(nativeSourcePolicy(LARGE_NATIVE_BYTES, true), 'archive');
  assert.equal(nativeSourcePolicy(LARGE_NATIVE_BYTES + 1, true), 'external_reference', 'a large model is never force-uploaded');
  assert.equal(nativeSourcePolicy(1024, false), 'external_reference', 'a run never uploads a native model per step');
  assert.throws(() => nativeSourcePolicy(-1, true), /size is required/);
  assert.throws(() => nativeSourcePolicy(Number.NaN, true), /size is required/);
});

test('5.5 file sources separate archived bytes, viewable history and rerun inputs', () => {
  const upload = { upload: { artifactId: 'artifact', version: 1 } };
  assert.deepEqual(fileSourceAvailability(upload, version, false, undefined, true), { archived: true, viewable: true, runnable: true, reasons: [] });
  assert.deepEqual(fileSourceAvailability(upload, version, true, undefined, false), { archived: false, viewable: false, runnable: false, reasons: ['source_unavailable'] });
  const device = { deviceId: 'device', path: 'C:\\\\models\\\\site.3dm' };
  assert.deepEqual(fileSourceAvailability(device, version, true), { archived: false, viewable: true, runnable: false, reasons: ['source_read_deferred'] });
  assert.deepEqual(fileSourceAvailability(device, version, false), { archived: false, viewable: true, runnable: false, reasons: ['source_device_offline', 'source_read_deferred'] });
  assert.deepEqual(fileSourceAvailability(device, undefined, true), { archived: false, viewable: false, runnable: false, reasons: ['source_unverified', 'source_read_deferred'] });
  assert.deepEqual(fileSourceAvailability(device, version, true, { ...version, sha256: 'sha256:' + 'b'.repeat(64) }).reasons, ['source_changed', 'source_read_deferred']);
});

test('5.5 an offline host keeps run history viewable but not rerunnable; a missing source is named and blocks reruns', async t => {
  const f = await workflowFixture(t);
  const query = await f.module('Query');
  const frozen = await f.freeze('Availability', { documentRoles: [f.role()], nodes: [{ instanceId: 'read', title: 'Read', kind: 'module', moduleRef: { moduleId: query.module.moduleId, version: 1 }, ports: [], parameters: { height: 1, width: 1 }, documentRoleId: 'model' }], relations: [], publicPorts: [] });
  const accepted = await f.runtime.submit(actor, frozen.input);
  await f.settled(accepted.runId);
  const current = readAvailability(f.runtime, actor, accepted.runId);
  assert.deepEqual([current.archived, current.viewable, current.runnable, current.reasons], [true, true, true, []]);
  // The bound native document is an external reference: offline, history is still viewable but not rerunnable.
  f.disconnect();
  await eventually(() => f.service.devices.list(actor.principalId, f.project.projectId).every(device => device.connectionState !== 'online'), 'device offline');
  const offline = readAvailability(f.runtime, actor, accepted.runId);
  assert.equal(offline.viewable, true); assert.equal(offline.runnable, false); assert.equal(offline.archived, true);
  assert.ok(offline.reasons.includes('binding_not_current') && offline.reasons.includes('source_host_offline'), offline.reasons.join());
  // A missing archived module source is reported as such and blocks reruns. Its history can no longer be
  // re-verified against the module bytes, so it is not presented as verified (accepted B3 rule).
  const [input] = f.service.store.require<any>('design_workflow_run', accepted.runId).view.inputRefs;
  const key = `${input.artifactId}:${input.version}`;
  f.service.store.put('artifact', key, { ...f.service.store.require<any>('artifact', key), availability: 'missing' });
  const missing = readAvailability(f.runtime, actor, accepted.runId);
  assert.equal(missing.archived, false); assert.equal(missing.runnable, false);
  assert.ok(missing.nodes.every(node => !node.runnable && node.reasons.includes('input_unavailable')));
  assert.ok(missing.reasons.includes('input_unavailable'));
});

test('5.5 a device-path file resource is reachable only while its device is online and is never a rerun input', async t => {
  const f = await workflowFixture(t);
  const graph = (f.http as unknown as { designWorkflows: DesignWorkflowHttp }).designWorkflows.graph;
  const resource = graph.create(actor, f.project.projectId, 'file', 'Site model', undefined, undefined, { location: { deviceId: f.credentials.deviceId, path: 'C:\\models\\site.3dm' } });
  const listed = () => graph.list(actor, f.project.projectId).resources.find(value => value.resourceId === resource.resourceId)!;
  assert.equal(listed().availability, 'available', 'reachable');
  assert.deepEqual(listed().availabilityReasons, ['source_unverified', 'source_read_deferred'], 'reachable is not a rerun input');
  assert.equal(resource.observedVersion, undefined, 'discovery and creation never read the bytes');
  f.disconnect();
  await eventually(() => f.service.devices.list(actor.principalId, f.project.projectId).every(device => device.connectionState !== 'online'), 'device offline');
  assert.equal(listed().availability, 'unavailable');
  assert.deepEqual(listed().availabilityReasons, ['source_device_offline', 'source_unverified', 'source_read_deferred']);
});
