// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CloudHttp } from '../src/http.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FolderAuthorizationRequest } from '@aimo/contracts';
import { fixture } from './durable-conversations-fixture.js';
import { projectFolders, ProjectFolders } from '../src/project-folders/service.js';
import { FolderAuthorizationBroker, type FolderPickerResult } from '../../connector/src/folder-authorization/broker.js';
import { LocalAgentConfig } from '../../connector/src/local-agent/config.js';

interface SavedRequest { request: FolderAuthorizationRequest; inputDigest: string; commitStarted?: boolean; cleanupRequired?: boolean }
async function rig(t: test.TestContext) {
  const f = await fixture(); const directory = join(f.directory, 'folder'); mkdirSync(directory);
  const config = new LocalAgentConfig(join(f.directory, 'connector', 'local-agent'), []);
  let resolve!: (result: FolderPickerResult) => void;
  const broker = new FolderAuthorizationBroker(config, 'device', async () => new Promise(done => { resolve = done; })); broker.setConnection('epoch');
  f.service.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'PC', connectionState: 'online', connectorVersion: '1', observedAt: null } });
  f.service.devices.supportsProjectFolderAuthorization = () => true; f.service.devices.folderConnectionEpoch = () => 'epoch';
  const deliver = async (_device: string, command: Parameters<typeof broker.handle>[0]) => broker.handle(command, 'epoch');
  f.service.devices.folderCommand = deliver;
  const svc = projectFolders(f.service), projectId = f.project.projectId;
  const saved = (id: string) => f.service.store.require<SavedRequest>('folder_authorization', id);
  t.after(async () => { svc.close(); broker.stop(); await f.close(); });
  return { ...f, config, broker, svc, projectId, deliver, saved,
    confirm: async () => { resolve({ status: 'confirmed', canonicalRoot: directory, permission: 'read' }); await new Promise(done => setImmediate(done)); },
    loseCommit: () => { f.service.devices.folderCommand = async (device, command) => { const reply = await deliver(device, command); if (command.action === 'commit') throw new Error('commit ACK lost'); return reply; }; },
    offline: () => { f.service.devices.folderCommand = async () => { throw new Error('offline'); }; },
    enabled: () => config.read().workspaces.some(grant => grant.enabled && grant.binding === 'authorized'),
    removeMembership: () => f.service.store.delete('membership', 'owner:' + projectId),
  };
}

for (const ending of ['cancel', 'expiry'] as const) test(`lost commit ACK followed by offline ${ending} keeps cleanup intent across restart`, async t => {
  const f = await rig(t);
  const request = await f.svc.create(f.actor, f.projectId, { requestId: ending, deviceId: 'device', readOnly: true });
  await f.confirm(); f.loseCommit();
  assert.equal((await f.svc.get(f.actor, f.projectId, request.authorizationId)).status, 'confirmed_pending_binding'); assert.equal(f.enabled(), true);
  f.offline();
  if (ending === 'cancel') await f.svc.cancel(f.actor, f.projectId, request.authorizationId);
  else {
    const row = f.saved(request.authorizationId); row.request.expiresAt = new Date(Date.now() - 1).toISOString(); f.service.store.put('folder_authorization', request.authorizationId, row);
    await f.svc.get(f.actor, f.projectId, request.authorizationId);
  }
  assert.equal(f.saved(request.authorizationId).request.status, ending === 'cancel' ? 'cancelled' : 'expired');
  assert.equal(f.saved(request.authorizationId).cleanupRequired, true); assert.equal(f.enabled(), true);
  f.svc.close(); const restarted = new ProjectFolders(f.service);
  try {
    f.removeMembership(); f.service.devices.folderCommand = f.deliver;
    await restarted.cleanup();
    assert.equal(f.enabled(), false); assert.equal(f.saved(request.authorizationId).cleanupRequired, false);
    assert.equal(f.service.store.all('project_folders').length, 0);
  } finally { restarted.close(); }
});

test('permission revoked while commit reply is in flight rejects binding and revokes independently of actor access', async t => {
  const f = await rig(t);
  const request = await f.svc.create(f.actor, f.projectId, { requestId: 'race', deviceId: 'device', readOnly: true }); await f.confirm();
  f.service.devices.folderCommand = async (device, command) => {
    const reply = await f.deliver(device, command);
    if (command.action === 'commit') { f.removeMembership(); f.offline(); }
    return reply;
  };
  await assert.rejects(f.svc.get(f.actor, f.projectId, request.authorizationId), /Project access/);
  assert.equal(f.saved(request.authorizationId).request.status, 'rejected'); assert.equal(f.saved(request.authorizationId).cleanupRequired, true);
  assert.equal(f.enabled(), true); assert.equal(f.service.store.all('project_folders').length, 0);
  f.service.devices.folderCommand = f.deliver; await f.svc.cleanup();
  assert.equal(f.enabled(), false); assert.equal(f.saved(request.authorizationId).cleanupRequired, false);
});

test('background sweep detects revoked project permission without any user polling', async t => {
  const f = await rig(t);
  const request = await f.svc.create(f.actor, f.projectId, { requestId: 'background', deviceId: 'device', readOnly: true }); await f.confirm();
  f.loseCommit(); await f.svc.get(f.actor, f.projectId, request.authorizationId); f.removeMembership();
  f.service.devices.folderCommand = f.deliver;
  await Promise.all([f.svc.cleanup(), f.svc.cleanup()]);
  assert.equal(f.saved(request.authorizationId).request.status, 'rejected'); assert.equal(f.enabled(), false);
  assert.equal(f.service.store.all('project_folders').length, 0);
});

test('cancel without a delivered receipt is durable and later closes its original native dialog', async t => {
  const f = await rig(t);
  const request = await f.svc.create(f.actor, f.projectId, { requestId: 'dialog', deviceId: 'device', readOnly: true });
  f.offline(); await f.svc.cancel(f.actor, f.projectId, request.authorizationId);
  assert.equal(f.saved(request.authorizationId).cleanupRequired, true);
  f.removeMembership(); f.service.devices.folderCommand = f.deliver; await f.svc.cleanup();
  assert.equal(f.saved(request.authorizationId).cleanupRequired, false);
  await f.confirm(); assert.equal(f.config.read().workspaces.length, 0);
});


test('HTTP startup resumes orphan cleanup without a project request or original membership', async t => {
  const f = await rig(t);
  const request = await f.svc.create(f.actor, f.projectId, { requestId: 'http-restart', deviceId: 'device', readOnly: true });
  await f.confirm(); f.loseCommit(); await f.svc.get(f.actor, f.projectId, request.authorizationId);
  f.offline(); await f.svc.cancel(f.actor, f.projectId, request.authorizationId);
  assert.equal(f.enabled(), true); f.svc.close(); f.removeMembership(); f.service.devices.folderCommand = f.deliver;
  const restartedHttp = new CloudHttp(f.service, { publicUrl: 'http://127.0.0.1:3000' });
  try {
    await new Promise<void>((resolve, reject) => {
      const poll = setInterval(() => { if (!f.enabled()) { clearInterval(poll); clearTimeout(deadline); resolve(); } }, 20);
      const deadline = setTimeout(() => { clearInterval(poll); reject(new Error('Startup cleanup did not revoke the orphan')); }, 10_000);
    });
    assert.equal(f.saved(request.authorizationId).cleanupRequired, false);
    assert.equal(f.service.store.all('project_folders').length, 0);
  } finally { await restartedHttp.close(); }
});
