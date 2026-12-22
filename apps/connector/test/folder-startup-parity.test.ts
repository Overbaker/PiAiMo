// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { main } from '../src/main.js';
import { runManaged } from '../src/managed.js';
import { ConnectorChannel, DeviceSession } from '../src/channel.js';
import { Journal } from '../src/journal.js';
import { privateDirectory, privateWrite, ownerIdentity } from '../src/security.js';
import { LocalAgentConfig } from '../src/local-agent/config.js';
import { localAgentCli } from '../src/local-agent/cli.js';
import type { FolderAuthorizationReply } from '@aimo/contracts/executor';

for (const entry of ['cli', 'managed'] as const) test(`${entry} production startup advertises and handles project folder consent via shared runtime`, { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const root = mkdtempSync(join(os.tmpdir(), 'aimo-folder-startup-'));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const input = new PassThrough(), output = new PassThrough(); output.resume();
  let complete!: () => void, failed!: (error: unknown) => void;
  const handled = new Promise<void>((resolve, reject) => { complete = resolve; failed = reject; });
  let running: Promise<void> | undefined;
  try {
    t.mock.method(os, 'homedir', () => join(root, 'home'));
    t.mock.method(childProcess, 'execFileSync', (executable: string) => {
      if (executable.endsWith('whoami.exe')) return '"fixture","S-1-5-21-1234"';
      assert.ok(executable.endsWith('powershell.exe')); return Buffer.alloc(0);
    }); syncBuiltinESMExports(); Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    // Linux temp paths under a spoofed win32 have no drive letter; drive policy is covered by allowed-drives.test.ts.
    t.mock.method(LocalAgentConfig.prototype as unknown as { driveAllowed(path: string): boolean }, 'driveAllowed', () => true);
    const directory = privateDirectory(join(root, 'device')), folder = join(root, 'files'); mkdirSync(folder);
    const journal = new Journal(join(directory, 'journal.sqlite'), 'paired-test', true); journal.close();
    privateWrite(join(directory, 'pairing.json'), JSON.stringify({ cloudUrl: 'https://cloud.test', journalIdentity: 'paired-test', owner: ownerIdentity(), credentials: { deviceId: 'device', deviceCredential: 'private', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' } }));
    t.mock.method(ConnectorChannel.prototype, 'run', async function(this: ConnectorChannel) {
      try {
        const broker = this.options.folderAuthorization;
        assert.ok(broker, 'Both real startup paths must construct the folder broker');
        assert.equal(broker.config, this.options.localAgent!.config, 'Folder grants and execution share the same owner config');
        assert.equal(typeof broker.onRevoke, 'function');
        let prompts = 0;
        // Replace only native interactive UI in this portable test. Startup and WSS handlers are production code.
        t.mock.method(broker, 'picker', async () => { prompts++; return { status: 'confirmed' as const, canonicalRoot: folder, permission: 'read' as const }; });
        Object.defineProperty(broker, 'available', { value: true, configurable: true });
        const messages: { kind: string; payload: FolderAuthorizationReply }[] = [];
        const session = new DeviceSession(this.options, text => messages.push(JSON.parse(text)));
        assert.equal(session.hello().capabilities.supportsProjectFolderAuthorization, true);
        session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch', heartbeatIntervalMs: 1000, maxMessageBytes: 4194304, serverTime: new Date().toISOString(), acceptsProjectFolderAuthorization: true });
        const common = { requestId: 'command', principalId: 'owner', projectId: 'project' };
        const envelope = (payload: unknown) => JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'folder.authorization.command', commandId: 'transport', connectionEpoch: 'epoch', sentAt: new Date().toISOString(), payload });
        await session.receive(envelope({ ...common, action: 'request', authorization: { authorizationId: 'authorization', principalId: 'owner', projectId: 'project', projectName: 'Project', deviceId: 'device', readOnly: true, connectionEpoch: 'epoch', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(), status: 'requested' } }));
        await new Promise(resolve => setImmediate(resolve));
        await session.receive(envelope({ ...common, action: 'status', authorizationId: 'authorization' }));
        assert.equal(messages.at(-1)!.payload.authorization?.status, 'confirmed_pending_binding');
        assert.deepEqual(broker.config.workspaces('device', 'owner', 'project'), []);
        await session.receive(envelope({ ...common, action: 'commit', authorizationId: 'authorization' }));
        assert.equal(messages.at(-1)!.payload.authorization?.status, 'authorized'); assert.equal(prompts, 1);
        assert.equal(broker.config.workspaces('device', 'owner', 'project').length, 1);
        session.close(); complete();
      } catch (error) { failed(error); throw error; }
    });
    running = entry === 'cli' ? main(['run', '--data-dir', directory]) : runManaged({ directory, cloudUrl: 'https://cloud.test', ownerPid: process.pid, ownerLockRoot: join(root, 'managed-owner') }, input, output);
    await handled;
    if (entry === 'managed') input.end();
    await running;
  } finally {
    input.end(); await running?.catch(() => {}); input.destroy(); output.destroy();
    Object.defineProperty(process, 'platform', platform); t.mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true });
  }
});

test('maintenance status exposes project workspace IDs for MCP registration without local paths or credentials', async t => {
  const root = mkdtempSync(join(os.tmpdir(), 'aimo-folder-status-')), folder = join(root, 'files'); mkdirSync(folder);
  try {
    const directory = join(root, 'device'), config = new LocalAgentConfig(join(directory, 'local-agent'), []);
    const grant = config.grant(folder, 'Files', true, { principalId: 'owner', projectId: 'project', deviceId: 'device' });
    const output: string[] = [];
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => { output.push(String(chunk)); return true; });
    await localAgentCli(['status', '--data-dir', directory]);
    const status = JSON.parse(output.join('')); assert.equal(status.workspaces[0].workspaceId, grant.id);
    assert.equal(status.workspaces[0].projectId, 'project'); assert.equal(status.workspaces[0].deviceId, 'device');
    assert.equal(output.join('').includes(folder), false); assert.equal(output.join('').includes('token'), false);
  } finally { t.mock.restoreAll(); rmSync(root, { recursive: true, force: true }); }
});
