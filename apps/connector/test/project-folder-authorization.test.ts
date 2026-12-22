// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FolderAuthorizationBroker, type FolderPickerResult } from '../src/folder-authorization/broker.js';
import { LocalAgentConfig } from '../src/local-agent/config.js';
import { LocalAgentBroker } from '../src/local-agent/broker.js';
import { PI_VERSION } from '../src/local-agent/sandbox.js';
import type { FolderAuthorizationCommand, FolderAuthorizationRequest, LocalAgentStart } from '@aimo/contracts/executor';

function rig() {
  const root = mkdtempSync(join(tmpdir(), 'aimo-folder-auth-')); const folder = join(root, 'files'); mkdirSync(folder);
  const config = new LocalAgentConfig(join(root, 'state', 'local-agent'), []);
  let resolve!: (value: FolderPickerResult) => void; let prompts = 0; let now = Date.now();
  const picker = async () => { prompts++; return new Promise<FolderPickerResult>(r => { resolve = r; }); };
  const broker = new FolderAuthorizationBroker(config, 'device', picker, true, () => now); broker.setConnection('epoch');
  const request = (authorizationId = 'auth-a', projectId = 'project-a', readOnly = true): FolderAuthorizationRequest => ({ authorizationId, principalId: 'owner', projectId, projectName: projectId, deviceId: 'device', connectionEpoch: 'epoch', readOnly, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 300000).toISOString(), status: 'requested' });
  const command = (action: 'status' | 'cancel' | 'commit', authorizationId = 'auth-a', projectId = 'project-a'): FolderAuthorizationCommand => ({ action, requestId: 'command', principalId: 'owner', projectId, authorizationId });
  const create = (authorization = request()) => broker.handle({ action: 'request', requestId: 'command', principalId: authorization.principalId, projectId: authorization.projectId, authorization }, 'epoch');
  return { root, folder, config, broker, request, command, create, picker, prompts: () => prompts, advance: () => { now += 300001; }, confirm: async (permission: 'read' | 'write' = 'read') => { resolve({ status: 'confirmed', canonicalRoot: folder, permission }); await new Promise(r => setImmediate(r)); }, cleanup: () => { broker.stop(); rmSync(root, { recursive: true, force: true }); } };
}

test('native confirmation stays pending until Cloud commit; duplicates, conflicts and device busy are bounded', async () => {
  const h = rig(); try {
    const request = h.request(); assert.equal((await h.create(request)).authorization?.status, 'awaiting_local_confirmation');
    assert.equal((await h.create(request)).authorization?.status, 'awaiting_local_confirmation'); assert.equal(h.prompts(), 1);
    assert.equal((await h.create({ ...request, readOnly: false })).error, 'folder_authorization_identity_conflict');
    assert.equal((await h.create(h.request('other'))).error, 'folder_authorization_busy');
    await h.confirm();
    const receipt = (await h.broker.handle(h.command('status'), 'epoch')).authorization!;
    assert.equal(receipt.status, 'confirmed_pending_binding'); assert.equal(JSON.stringify(receipt).includes(h.folder), false);
    assert.deepEqual(h.config.workspaces('device', 'owner', 'project-a'), []);
    assert.throws(() => h.config.require(receipt.workspace!.workspaceId, 1, true, { principalId: 'owner', projectId: 'project-a', deviceId: 'device' }));
    assert.equal((await h.broker.handle(h.command('commit'), 'epoch')).authorization?.status, 'authorized');
    assert.equal(h.config.workspaces('device', 'owner', 'project-a').length, 1);
    assert.equal((await h.broker.handle(h.command('cancel'), 'epoch')).authorization?.status, 'authorized');
    assert.equal((await h.create(request)).authorization?.status, 'authorized'); assert.equal(h.prompts(), 1);
  } finally { h.cleanup(); }
});

test('same path across projects creates independent identities, permissions, inventory and revocation', async () => {
  const h = rig(); try {
    await h.create(); await h.confirm(); const a = (await h.broker.handle(h.command('commit'), 'epoch')).authorization!.workspace!;
    await h.create(h.request('auth-b', 'project-b', false)); await h.confirm('write'); const b = (await h.broker.handle(h.command('commit', 'auth-b', 'project-b'), 'epoch')).authorization!.workspace!;
    assert.notEqual(a.workspaceId, b.workspaceId); assert.equal(a.readOnly, true); assert.equal(b.readOnly, false);
    assert.deepEqual(h.config.workspaces('device', 'other', 'project-a'), []);
    assert.throws(() => h.config.require(a.workspaceId, 1, true, { principalId: 'owner', projectId: 'project-b', deviceId: 'device' }));
    assert.equal((await h.broker.handle({ action: 'revoke', requestId: 'revoke', principalId: 'owner', projectId: 'project-a', workspaceId: a.workspaceId, grantRevision: 1 }, 'epoch')).error, undefined);
    assert.throws(() => h.config.require(a.workspaceId, 1, true, { principalId: 'owner', projectId: 'project-a', deviceId: 'device' }));
    assert.equal(h.config.require(b.workspaceId, 1, false, { principalId: 'owner', projectId: 'project-b', deviceId: 'device' }).enabled, true);
    assert.equal((await h.broker.handle(h.command('commit'), 'epoch')).authorization?.workspace?.enabled, false);
  } finally { h.cleanup(); }
});

test('cancel, expired request and old connection win against late native confirmation', async () => {
  for (const mode of ['cancel', 'expire', 'disconnect'] as const) {
    const h = rig(); try {
      await h.create();
      if (mode === 'cancel') await h.broker.handle(h.command('cancel'), 'epoch');
      if (mode === 'expire') h.advance();
      if (mode === 'disconnect') { h.broker.setConnection(null); h.broker.setConnection('new'); }
      await h.confirm();
      const result = await h.broker.handle(h.command('status'), mode === 'disconnect' ? 'new' : 'epoch');
      assert.equal(result.authorization?.status, mode === 'cancel' ? 'cancelled' : mode === 'expire' ? 'expired' : 'unavailable');
      assert.equal(h.config.read().workspaces.length, 0);
    } finally { h.cleanup(); }
  }
});

test('durable confirmation recovers after reconnect without a second prompt; unanswered restart is terminal', async () => {
  const h = rig(); try {
    await h.create(); await h.confirm(); h.broker.stop();
    const recovered = new FolderAuthorizationBroker(h.config, 'device', h.picker); recovered.setConnection('new');
    assert.equal((await recovered.handle(h.command('status'), 'new')).authorization?.status, 'confirmed_pending_binding');
    assert.equal((await recovered.handle(h.command('commit'), 'new')).authorization?.status, 'authorized'); assert.equal(h.prompts(), 1);
    recovered.stop();
  } finally { h.cleanup(); }
  const h2 = rig(); try {
    await h2.create();
    const recovered = new FolderAuthorizationBroker(h2.config, 'device', h2.picker); recovered.setConnection('new');
    assert.equal((await recovered.handle(h2.command('status'), 'new')).authorization?.status, 'unavailable'); recovered.stop();
  } finally { h2.cleanup(); }
});

test('legacy global grants cannot enter inventory or new execution, existing journal remains queryable', async () => {
  const h = rig(); let executor: LocalAgentBroker | undefined; try {
    const grant = h.config.grant(h.folder, 'old', true, { principalId: 'owner', projectId: 'project-a', deviceId: 'device' });
    const config = JSON.parse(readFileSync(h.config.path, 'utf8')); delete config.schemaVersion;
    for (const field of ['principalId', 'projectId', 'deviceId', 'binding']) delete config.workspaces[0][field]; writeFileSync(h.config.path, JSON.stringify(config));
    assert.equal(h.config.read().workspaces[0].binding, 'legacy'); assert.deepEqual(h.config.workspaces('device', 'owner', 'project-a'), []);
    executor = new LocalAgentBroker(h.config.directory, 'device', undefined, h.config); executor.setConnected(true);
    const start: LocalAgentStart = { jobId: 'job', requestId: 'request', operation: { kind: 'read', arguments: { path: 'file' } }, scope: { principalId: 'owner', projectId: 'project-a', deviceId: 'device', workspaceId: grant.id, grantRevision: 1, readOnly: true, conversationId: 'conversation', parentRunId: 'run', durableTaskId: 'task', durableCallId: 'call', workingSetRevision: 1, targets: [], mcpServerIds: [], runtimeVersion: PI_VERSION, deadlineUtc: new Date(Date.now() + 60000).toISOString() } };
    assert.equal((await executor.handle({ requestId: 'start', projectId: 'project-a', action: 'start', job: start })).error, 'workspace_grant_stale');
    executor.journal.put({ start, image: 'legacy', container: 'old', job: { jobId: 'job', parentRunId: 'run', deviceId: 'device', workspaceId: grant.id, revision: 1, phase: 'terminal', outcome: 'unknown', eventSequence: 1, scopeDigest: 'sha256:' + 'a'.repeat(64), runtimeVersion: PI_VERSION, outputs: [] } });
    assert.equal((await executor.handle({ requestId: 'query', projectId: 'project-a', action: 'status', jobId: 'job' })).job?.outcome, 'unknown');
    assert.equal((await executor.handle({ requestId: 'start', projectId: 'project-a', action: 'start', job: start })).job?.outcome, 'unknown');
  } finally { executor?.stop(); await executor?.drain(); executor?.close(); h.cleanup(); }
});

test('folder WSS capability is independent of sandbox and current epoch fences native prompts', async () => {
  const { DeviceSession } = await import('../src/channel.js'); const { harness } = await import('./helpers.js');
  const h = rig(); const execution = harness(); const sent: Record<string, unknown>[] = [];
  const session = new DeviceSession({ credentials: { deviceId: 'device', deviceCredential: 'private', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, cloudUrl: 'https://cloud.test', connectorInstanceId: 'instance', engine: execution.engine, folderAuthorization: h.broker }, value => sent.push(JSON.parse(value)));
  try {
    assert.equal(session.hello().capabilities.supportsProjectFolderAuthorization, true);
    assert.equal(session.hello().capabilities.supportsLocalAgent, undefined);
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString(), acceptsProjectFolderAuthorization: true });
    const envelope = { schemaVersion: 'aimo/v1', kind: 'folder.authorization.command', commandId: 'command', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload: { requestId: 'transport', principalId: 'owner', projectId: 'project-a', action: 'request', authorization: h.request() } };
    await assert.rejects(session.receive(JSON.stringify({ ...envelope, connectionEpoch: 'old' }))); assert.equal(h.prompts(), 0);
    await session.receive(JSON.stringify(envelope)); assert.equal(sent.at(-1)?.kind, 'folder.authorization.reply'); assert.equal(h.prompts(), 1);
    session.close(); await h.confirm(); assert.equal(h.config.read().workspaces.length, 0);
  } finally { session.close(); execution.close(); h.cleanup(); }
});

test('unavailable helper, unsafe selected roots and mismatched identities never create grants', async () => {
  const h = rig(); try {
    const unavailable = new FolderAuthorizationBroker(h.config, 'device', h.picker, false); unavailable.setConnection('epoch');
    const request = h.request();
    assert.equal((await unavailable.handle({ requestId: 'command', action: 'request', principalId: 'owner', projectId: 'project-a', authorization: request }, 'epoch')).authorization?.status, 'unavailable'); assert.equal(h.prompts(), 0); unavailable.stop();
    assert.throws(() => h.config.grant(h.folder, 'global', true));
    assert.equal((await h.create({ ...h.request('cross'), deviceId: 'other' })).error, 'folder_authorization_identity_mismatch');
    const unsafe = new FolderAuthorizationBroker(h.config, 'device', async () => ({ status: 'confirmed', canonicalRoot: h.root, permission: 'read' })); unsafe.setConnection('epoch');
    await unsafe.handle({ requestId: 'command', action: 'request', principalId: 'owner', projectId: 'project-a', authorization: h.request('unsafe') }, 'epoch');
    await new Promise(r => setImmediate(r));
    assert.equal((await unsafe.handle(h.command('status', 'unsafe'), 'epoch')).authorization?.status, 'rejected'); assert.equal(h.config.read().workspaces.length, 0); unsafe.stop();
  } finally { h.cleanup(); }
});

test('pasted path is only a native location hint; receipts store its digest and changed hint replays conflict', async () => {
  const h = rig(); let seen: import('../src/folder-authorization/broker.js').FolderPickerRequest | undefined;
  let finish!: (result: FolderPickerResult) => void;
  const broker = new FolderAuthorizationBroker(h.config, 'device', async request => { seen = request; return new Promise<FolderPickerResult>(resolve => { finish = resolve; }); }); broker.setConnection('epoch');
  try {
    const hint = join(h.root, 'candidate-path'); mkdirSync(hint);
    const command: FolderAuthorizationCommand = { requestId: 'command', action: 'request', principalId: 'owner', projectId: 'project-a', authorization: h.request(), pathHint: hint };
    const first = await broker.handle(command, 'epoch');
    assert.equal(first.authorization?.status, 'awaiting_local_confirmation'); assert.equal(seen?.pathHint, hint);
    assert.equal(h.config.read().workspaces.length, 0, 'A candidate string is never a grant');
    assert.equal(JSON.stringify(first).includes(hint), false);
    const persisted = readFileSync(join(h.config.directory, 'folder-authorizations.json'), 'utf8');
    assert.equal(persisted.includes(hint), false); assert.match(persisted, /"pathHintDigest":"[a-f0-9]{64}"/);
    assert.equal((await broker.handle(command, 'epoch')).authorization?.status, 'awaiting_local_confirmation');
    assert.equal((await broker.handle({ ...command, pathHint: h.folder }, 'epoch')).error, 'folder_authorization_identity_conflict');
    const { pathHint: _omitted, ...withoutHint } = command;
    assert.equal((await broker.handle(withoutHint, 'epoch')).error, 'folder_authorization_identity_conflict');
    finish({ status: 'confirmed', canonicalRoot: h.folder, permission: 'read' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal((await broker.handle(h.command('status'), 'epoch')).authorization?.status, 'confirmed_pending_binding');
    assert.equal(h.config.read().workspaces[0].path, h.folder, 'Only the separately confirmed native selection is saved');
    broker.stop();
    const recovered = new FolderAuthorizationBroker(h.config, 'device', async () => { throw new Error('must not reopen'); }); recovered.setConnection('new');
    assert.equal((await recovered.handle(command, 'new')).authorization?.status, 'confirmed_pending_binding');
    assert.equal((await recovered.handle({ ...command, pathHint: h.folder }, 'new')).error, 'folder_authorization_identity_conflict'); recovered.stop();
  } finally { broker.stop(); h.cleanup(); }
});

test('relative and control-character path hints are refused before any native prompt', async () => {
  const h = rig(); try {
    for (const pathHint of ['relative/folder', '../folder', 'file:///tmp/folder', join(h.root, 'bad\nfolder'), join(h.root, '\u202efolder')]) {
      const result = await h.broker.handle({ requestId: 'hint', action: 'request', principalId: 'owner', projectId: 'project-a', authorization: h.request(), pathHint }, 'epoch');
      assert.equal(result.error, 'folder_path_hint_invalid');
    }
    for (const pathHint of [h.root, join(h.root, 'missing')]) {
      const result = await h.broker.handle({ requestId: 'hint', action: 'request', principalId: 'owner', projectId: 'project-a', authorization: h.request(), pathHint }, 'epoch');
      assert.equal(result.error, 'folder_path_hint_unsafe');
    }
    assert.equal(h.prompts(), 0); assert.equal(h.config.read().workspaces.length, 0);
  } finally { h.cleanup(); }
});
