// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FolderAuthorizationCommand, FolderAuthorizationReply } from '@aimo/contracts';
import { fixture } from './durable-conversations-fixture.js';
import { projectFolders } from '../src/project-folders/service.js';
import { LocalAgentConfig } from '../../connector/src/local-agent/config.js';
import { FolderAuthorizationBroker, type FolderPickerResult } from '../../connector/src/folder-authorization/broker.js';

async function rig(t: test.TestContext) {
  const f = await fixture({ designWorkflows: true });
  const path = join(f.directory, 'project-files'); mkdirSync(path);
  const config = new LocalAgentConfig(join(f.directory, 'device', 'local-agent'));
  let resolvePicker: (result: FolderPickerResult) => void = () => {}; let prompts = 0;
  const broker = new FolderAuthorizationBroker(config, 'device', async () => { prompts++; return new Promise(resolve => { resolvePicker = resolve; }); });
  broker.setConnection('epoch');
  t.after(async () => { broker.stop(); await f.close(); });
  f.service.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Design PC', connectionState: 'online', connectorVersion: '1', observedAt: null } });
  f.service.devices.supportsProjectFolderAuthorization = () => true;
  f.service.devices.folderConnectionEpoch = () => 'epoch';
  const commands: FolderAuthorizationCommand[] = [];
  f.service.devices.folderCommand = async (_device, command) => { commands.push(command); return broker.handle(command, 'epoch'); };
  const svc = projectFolders(f.service), projectId = f.project.projectId;
  return { ...f, config, broker, svc, projectId, path, commands, prompts: () => prompts, confirm: async (readOnly = true) => { resolvePicker({ status: 'confirmed', canonicalRoot: path, permission: readOnly ? 'read' : 'write' }); await new Promise(resolve => setImmediate(resolve)); }, cancelPicker: async () => { resolvePicker({ status: 'cancelled' }); await new Promise(resolve => setImmediate(resolve)); } };
}

test('project request requires local confirmation, binds once and keeps raw hint outside cloud state', async t => {
  const f = await rig(t);
  const wallNow = Date.now; t.mock.method(Date, 'now', () => wallNow() + 1); // A clock tick must not extend the encoded five-minute TTL.
  const input = { requestId: 'first', deviceId: 'device', readOnly: true, pathHint: f.path };
  const req = await f.svc.create(f.actor, f.projectId, input);
  assert.equal(req.status, 'awaiting_local_confirmation', JSON.stringify(req));
  assert.equal(Date.parse(req.expiresAt) - Date.parse(req.createdAt), 300_000); assert.equal(f.prompts(), 1);
  assert.equal((await f.svc.list(f.actor, f.projectId)).folders.length, 0);
  assert.equal((await f.svc.create(f.actor, f.projectId, input)).authorizationId, req.authorizationId);
  assert.equal(f.prompts(), 1);
  await f.confirm();
  const authorized = await f.svc.get(f.actor, f.projectId, req.authorizationId);
  assert.equal(authorized.status, 'authorized');
  const list = await f.svc.list(f.actor, f.projectId);
  assert.equal(list.folders.length, 1); assert.equal(list.defaultWorkspaceId, authorized.workspace!.workspaceId);
  assert.equal(list.folders[0]!.readOnly, true); assert.equal(list.folders[0]!.availability, 'available');
  assert.equal(JSON.stringify(f.service.store.all('folder_authorization')).includes(f.path), false);
  assert.equal(JSON.stringify(list).includes(f.path), false);
  assert.equal(readFileSync(join(f.config.directory, 'folder-authorizations.json'), 'utf8').includes(f.path), false);
  await assert.rejects(f.svc.create(f.actor, f.projectId, { ...input, pathHint: f.path + '-changed' }), /different project or permission/);
});

test('same physical folder has independent project grants, defaults use CAS and revoke is isolated', async t => {
  const f = await rig(t), other = f.service.createProject(f.actor, 'B');
  const a = await f.svc.create(f.actor, f.projectId, { requestId: 'a', deviceId: 'device', readOnly: true }); await f.confirm();
  const aa = await f.svc.get(f.actor, f.projectId, a.authorizationId);
  assert.equal((await f.svc.list(f.actor, other.projectId)).folders.length, 0);
  await assert.rejects(f.svc.create(f.actor, other.projectId, { requestId: 'a', deviceId: 'device', readOnly: true }), /different project/);
  const b = await f.svc.create(f.actor, other.projectId, { requestId: 'b', deviceId: 'device', readOnly: false }); await f.confirm(false);
  const bb = await f.svc.get(f.actor, other.projectId, b.authorizationId);
  assert.equal(aa.status, 'authorized', JSON.stringify(aa)); assert.equal(bb.status, 'authorized', JSON.stringify(bb));
  assert.notEqual(aa.workspace!.workspaceId, bb.workspace!.workspaceId);
  const list = await f.svc.list(f.actor, f.projectId);
  await assert.rejects(f.svc.setDefault(f.actor, f.projectId, { workspaceId: null, expectedRevision: list.revision - 1 }), /changed/);
  const revoked = await f.svc.revoke(f.actor, f.projectId, aa.workspace!.workspaceId, list.revision);
  assert.equal(revoked.folders[0]!.state, 'revoked');
  assert.equal((await f.svc.list(f.actor, other.projectId)).folders[0]!.enabled, true);
  assert.throws(() => f.svc.assertGrant('owner', f.projectId, 'device', aa.workspace!.workspaceId, aa.workspace!.grantRevision), /not currently authorized/);
});

test('cancel racing commit never attaches a usable grant and late local authorization is revoked', async t => {
  const f = await rig(t);
  const req = await f.svc.create(f.actor, f.projectId, { requestId: 'race', deviceId: 'device', readOnly: true }); await f.confirm();
  const original = f.service.devices.folderCommand.bind(f.service.devices);
  let commitReply: (reply: FolderAuthorizationReply) => void = () => {};
  let signalCommit: () => void = () => {};
  const committed = new Promise<void>(resolve => { signalCommit = resolve; });
  f.service.devices.folderCommand = async (device, command) => {
    const reply = await original(device, command);
    if (command.action === 'commit') { return new Promise(resolve => { commitReply = () => resolve(reply); signalCommit(); }); }
    return reply;
  };
  const getting = f.svc.get(f.actor, f.projectId, req.authorizationId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([committed, getting.then(result => { throw new Error('Commit was not reached: ' + JSON.stringify(result)); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for commit')), 5000); })]); }
  finally { if (timer) clearTimeout(timer); }
  const cancelled = await f.svc.cancel(f.actor, f.projectId, req.authorizationId); assert.equal(cancelled.status, 'cancelled');
  commitReply({ requestId: 'ignored' }); await getting;
  assert.equal((await f.svc.list(f.actor, f.projectId)).folders.length, 0);
  assert.equal(f.config.workspaces('device', 'owner', f.projectId).filter(workspace => workspace.enabled).length, 0);
});

test('lost commit reply is reconciled without duplicate grants or native dialogs', async t => {
  const f = await rig(t);
  const req = await f.svc.create(f.actor, f.projectId, { requestId: 'lost', deviceId: 'device', readOnly: true }); await f.confirm();
  const original = f.service.devices.folderCommand.bind(f.service.devices); let lost = true;
  f.service.devices.folderCommand = async (device, command) => { const reply = await original(device, command); if (command.action === 'commit' && lost) { lost = false; throw new Error('lost'); } return reply; };
  assert.equal((await f.svc.get(f.actor, f.projectId, req.authorizationId)).status, 'confirmed_pending_binding');
  assert.equal((await f.svc.get(f.actor, f.projectId, req.authorizationId)).status, 'authorized');
  assert.equal(f.prompts(), 1); assert.equal(f.config.read().workspaces.length, 1);
});

test('HTTP endpoints enforce project access, CSRF, default inheritance and old Connector capability', async t => {
  const f = await rig(t);
  const denied = await f.request(`/projects/${f.projectId}/folders`, 'GET', undefined, f.foreign); assert.equal(denied.status, 403);
  const address = f.http.server.address();
  if (!address || typeof address === 'string' || f.actor.kind !== 'user') throw new Error('HTTP fixture unavailable');
  const missingCsrf = await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/${f.projectId}/folder-authorizations`, { method: 'POST', headers: { Cookie: 'aimo_session=' + f.actor.sessionId, 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: 'no-csrf', deviceId: 'device', readOnly: true }) });
  assert.equal(missingCsrf.status, 403); assert.equal((await missingCsrf.json()).code, 'csrf_invalid'); assert.equal(f.prompts(), 0);
  const request = await f.request(`/projects/${f.projectId}/folder-authorizations`, 'POST', { requestId: 'http', deviceId: 'device', readOnly: true }); assert.equal(request.status, 200);
  const req = await request.json(); await f.confirm(); await f.svc.get(f.actor, f.projectId, req.authorizationId);
  const boardsResponse = await f.request(`/projects/${f.projectId}/boards`, 'POST', { name: 'Folder test board' });
  assert.equal(boardsResponse.status, 201);
  const board = await boardsResponse.json();
  const response = await f.request(`/projects/${f.projectId}/task-areas`, 'POST', { clientRequestId: 'new-area', boardId: board.boardId, expectedBoardRevision: board.revision, title: 'New area' });
  assert.equal(response.status, 200); const area = await response.json();
  assert.equal(area.draft.executionContext.workspaceId, (await f.svc.list(f.actor, f.projectId)).defaultWorkspaceId);
  f.service.devices.supportsProjectFolderAuthorization = () => false;
  await assert.rejects(f.svc.create(f.actor, f.projectId, { requestId: 'old', deviceId: 'device', readOnly: true }), /Update Connector/);
});

test('offline revocation refuses new work immediately without claiming device stopped', async t => {
  const f = await rig(t);
  const req = await f.svc.create(f.actor, f.projectId, { requestId: 'offline', deviceId: 'device', readOnly: true }); await f.confirm();
  const result = await f.svc.get(f.actor, f.projectId, req.authorizationId), list = await f.svc.list(f.actor, f.projectId);
  f.service.devices.folderCommand = async () => { throw new Error('offline'); };
  const revoked = await f.svc.revoke(f.actor, f.projectId, result.workspace!.workspaceId, list.revision);
  assert.equal(revoked.folders[0]!.state, 'revoking'); assert.equal(revoked.folders[0]!.reason, 'awaiting_device_confirmation');
  assert.throws(() => f.svc.assertGrant('owner', f.projectId, 'device', result.workspace!.workspaceId, result.workspace!.grantRevision));
});
