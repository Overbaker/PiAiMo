// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './durable-conversations-fixture.js';

test('project GET, list and settings PATCH expose the current inherited profile at revision zero', async () => {
  const f = await fixture();
  let defaults = ['aimo-core'];
  f.ports.defaultProfile = () => defaults;
  const path = '/projects/' + f.project.projectId;
  try {
    const read = await f.request(path);
    assert.equal(read.status, 200);
    assert.deepEqual((await read.json()).extensionProfile, { revision: 0, extensions: ['aimo-core'] });
    const list = await f.request('/projects');
    assert.deepEqual((await list.json()).projects[0].extensionProfile, { revision: 0, extensions: ['aimo-core'] });
    defaults = ['aimo-core', 'optional'];
    const updated = await f.request(path + '/settings', 'PATCH', { expectedRevision: 0, approvalMode: 'ask' });
    assert.equal(updated.status, 200);
    assert.deepEqual((await updated.json()).extensionProfile, { revision: 0, extensions: defaults });
    assert.equal(f.http.durable.settings.read(f.project.projectId).profile, undefined);
    const configured = await f.request(path + '/extension-profile', 'PUT', { expectedRevision: 0, extensions: ['aimo-core'] });
    assert.equal(configured.status, 200);
    assert.deepEqual((await (await f.request(path)).json()).extensionProfile, { revision: 1, extensions: ['aimo-core'] });
  } finally { await f.close(); }
});
