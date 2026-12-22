// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloudHttp } from '../src/http.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('project settings default, PATCH CAS, authorization, validation and persistence', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-project-settings-'));
  let service = serviceAt(directory, new ManagedPiFactory(), true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  try {
    const task = newTask(service), projectId = task.project.projectId;
    assert.deepEqual(task.project.settings, { approvalMode: 'ask', revision: 0 });
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const session = service.auth.login('round2', 'round2-test-only');
    const patch = (body: unknown, csrf = session.session.csrfToken) => fetch(`http://127.0.0.1:${address.port}/api/v1/projects/${projectId}/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: 'aimo_session=' + session.sessionId, 'x-csrf-token': csrf, origin: 'http://127.0.0.1:3000' }, body: JSON.stringify(body) });
    assert.equal((await patch({ approvalMode: 'yolo', expectedRevision: 0 }, 'wrong')).status, 403);
    assert.equal((await patch({ approvalMode: 'bad', expectedRevision: 0 })).status, 400);
    const first = await patch({ approvalMode: 'yolo', expectedRevision: 0 });
    assert.equal(first.status, 200); assert.deepEqual((await first.json()).settings, { approvalMode: 'yolo', revision: 1, formalSpecs: false });
    assert.equal((await patch({ approvalMode: 'ask', expectedRevision: 0 })).status, 409);
    assert.throws(() => service.updateProjectSettings({ ...actor, principalId: 'other' }, projectId, { approvalMode: 'ask', expectedRevision: 1 }), /access/i);
    assert.throws(() => service.updateProjectSettings({ kind: 'device', deviceId: 'device' }, projectId, { approvalMode: 'ask', expectedRevision: 1 }), /Only users/);
    const key = actor.principalId + ':' + projectId;
    for (const role of ['viewer', 'unknown']) {
      service.store.put('membership', key, { principalId: actor.principalId, projectId, role });
      assert.equal((await patch({ approvalMode: 'ask', expectedRevision: 1 })).status, 403);
    }
    for (const role of ['owner', 'editor', undefined]) {
      service.store.put('membership', key, { principalId: actor.principalId, projectId, ...(role ? { role } : {}) });
      const revision = service.project(actor, projectId).settings!.revision;
      assert.equal((await patch({ approvalMode: 'yolo', expectedRevision: revision })).status, 200);
    }
    await http.close(); await service.close(); service = serviceAt(directory, new ManagedPiFactory());
    assert.deepEqual(service.project(actor, projectId).settings, { approvalMode: 'yolo', revision: 4 });
  } finally { await http.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('historical projects expose ask but freeze default provenance', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-project-legacy-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  try {
    const task = newTask(service); const { settings: _settings, ...legacy } = task.project;
    service.store.put('project', task.project.projectId, legacy);
    assert.deepEqual(service.project(actor, task.project.projectId).settings, { approvalMode: 'ask', revision: 0 });
    const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    assert.equal(service.getRun(actor, receipt.runId).run.frozenInput.approvalMode, 'ask');
    assert.deepEqual(service.getRun(actor, receipt.runId).run.approvalResolution, { source: 'default', projectSettingsRevision: 0 });
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'finish');
    assert.deepEqual(service.updateProjectSettings(actor, task.project.projectId, { approvalMode: 'yolo', expectedRevision: 0 }).settings, { approvalMode: 'yolo', revision: 1 });
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
