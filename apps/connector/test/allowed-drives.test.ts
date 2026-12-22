// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedDrivesFromRegOutput, createAllowedDrivesReader, parseAllowedDrives, workspaceDriveAllowed } from '../src/local-agent/allowed-drives.js';
import { LocalAgentConfig } from '../src/local-agent/config.js';

test('drive policy accepts only comma-separated letters and defaults the entire invalid value', () => {
  assert.deepEqual(parseAllowedDrives(' c, d ,E,c '), ['C', 'D', 'E']);
  for (const value of [undefined, '', ' ', 'C,', ',D', 'C,,D', 'CD', 'C:D', 'C;D', 'C,1', 'C,É', 'ſ', 'C:\\']) {
    assert.deepEqual(parseAllowedDrives(value), ['C', 'D']);
  }
});

test('drive policy caches success and failures for exactly sixty seconds', () => {
  let now = 0, calls = 0, value = 'E', fail = false;
  const read = createAllowedDrivesReader({ platform: 'win32', clock: () => now, reader: () => {
    calls++; if (fail) throw new Error('registry unavailable'); return value;
  } });
  assert.deepEqual(read(), ['E']);
  value = 'F'; now = 59_999; assert.deepEqual(read(), ['E']); assert.equal(calls, 1);
  now = 60_000; assert.deepEqual(read(), ['F']); assert.equal(calls, 2);
  fail = true; now = 120_000; assert.deepEqual(read(), ['C', 'D']);
  fail = false; now = 179_999; assert.deepEqual(read(), ['C', 'D']); assert.equal(calls, 3);
  now = 180_000; assert.deepEqual(read(), ['F']); assert.equal(calls, 4);
  now = 1; assert.deepEqual(read(), ['F']); assert.equal(calls, 5);
});

test('non-Windows policy never reads the registry', () => {
  for (const platform of ['linux', 'darwin'] as const) {
    let reads = 0; const read = createAllowedDrivesReader({ platform, reader: () => { reads++; return 'E'; } });
    assert.deepEqual(read(), ['C', 'D']); assert.equal(reads, 0);
  }
});

test('only ordinary absolute drive roots are allowed', () => {
  for (const path of ['C:relative', '\\relative', '/relative', 'C:/folder', '\\\\server\\share\\folder',
    '\\\\?\\UNC\\server\\share\\folder', '\\\\?\\C:\\folder', '\\\\.\\C:\\folder', '\\Device\\HarddiskVolume1\\folder']) {
    assert.equal(workspaceDriveAllowed(path, ['C', 'D']), false, path);
  }
  assert.equal(workspaceDriveAllowed('c:\\folder', ['c']), true);
});

test('drive membership is necessary and sufficient; UNC paths are always refused', () => {
  const letter = fc.integer({ min: 65, max: 90 }).map(value => String.fromCharCode(value));
  const segment = fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'), { minLength: 1, maxLength: 20 }).map(value => value.join(''));
  const suffix = fc.array(segment, { minLength: 1, maxLength: 8 }).map(value => value.join('\\'));
  fc.assert(fc.property(letter, fc.uniqueArray(letter), suffix, fc.boolean(), (drive, drives, path, lower) => {
    const actual = lower ? drive.toLowerCase() : drive;
    assert.equal(workspaceDriveAllowed(actual + ':\\' + path, drives), drives.includes(drive));
  }));
  fc.assert(fc.property(segment, segment, suffix, fc.uniqueArray(letter), (server, share, path, drives) => {
    assert.equal(workspaceDriveAllowed('\\\\' + server + '\\' + share + '\\' + path, drives), false);
    assert.equal(workspaceDriveAllowed('\\\\?\\UNC\\' + server + '\\' + share + '\\' + path, drives), false);
  }));
});

test('Windows grant, admission and inventory use the canonical path and refreshed policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-drives-'));
  try {
    let drives = ['D'];
    const identity = { principalId: 'owner', projectId: 'project', deviceId: 'device' };
    const config = new LocalAgentConfig(join(root, 'state', 'local-agent'), [], {
      platform: 'win32', allowedDrives: () => drives,
      canonicalize: path => path === 'C:\\alias' ? 'E:\\project' : path,
    });
    const refused = { code: 'workspace_drive_not_allowed' };
    assert.throws(() => config.grant('C:\\alias', 'Alias', false, identity), refused);
    assert.throws(() => config.grant('\\\\server\\share\\project', 'UNC', false, identity), refused);
    assert.equal(config.read().workspaces.length, 0);
    const grant = config.grant('D:\\project', 'Project', false, identity);
    assert.equal(config.require(grant.id, grant.revision, false, identity).id, grant.id);
    drives = ['E'];
    assert.throws(() => config.require(grant.id, grant.revision, false, identity), refused);
    const [workspace] = config.workspaces('device', 'owner', 'project');
    assert.equal(workspace?.availability, 'unavailable');
    assert.equal(workspace?.reason, 'workspace_drive_not_allowed');
    drives = ['D'];
    assert.equal(config.workspaces('device', 'owner', 'project')[0]?.availability, 'available');
    config.revoke(grant.id);
    assert.equal(config.workspaces('device', 'owner', 'project')[0]?.availability, 'revoked');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('non-Windows grants retain existing behavior without consulting drive policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-drives-'));
  try {
    const identity = { principalId: 'owner', projectId: 'project', deviceId: 'device' };
    const config = new LocalAgentConfig(join(root, 'state', 'local-agent'), [], {
      platform: 'linux', allowedDrives: () => assert.fail('drive policy read'), canonicalize: path => path,
    });
    const grant = config.grant('/workspace/project', 'Project', false, identity);
    assert.equal(config.require(grant.id, grant.revision, false, identity).id, grant.id);
    assert.equal(config.workspaces('device', 'owner', 'project')[0]?.availability, 'available');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('host document paths (Rhino/GH and future hosts) never consult the local-tool drive allow list', () => {
  const source = (name: string) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  for (const name of ['router.ts', 'document-paths.ts', 'file-policy.ts', 'runtime.ts', 'managed-output-policy.ts']) {
    assert.doesNotMatch(source(name), /allowed-drives|workspaceDriveAllowed|AllowedWorkspaceDrives/, name);
  }
  assert.doesNotMatch(source('router.ts'), /local-agent\/config/);
  assert.doesNotMatch(source('document-paths.ts'), /local-agent\/config/);
});

test('reg.exe output: leading spaces, empty, expand-type and multi-line values never yield a partial policy', () => {
  const key = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\AiMoOutput\r\n';
  assert.equal(allowedDrivesFromRegOutput(key + '    AllowedWorkspaceDrives    REG_SZ    C,D\r\n\r\n'), 'C,D');
  assert.equal(allowedDrivesFromRegOutput(key + '    AllowedWorkspaceDrives    REG_SZ\r\n'), '');
  assert.equal(allowedDrivesFromRegOutput(key + '    AllowedWorkspaceDrives    REG_EXPAND_SZ    E\r\n'), undefined);
  const multiline = allowedDrivesFromRegOutput(key + '    AllowedWorkspaceDrives    REG_SZ    E\r\nF\r\n');
  assert.equal(multiline, ''); assert.deepEqual(parseAllowedDrives(multiline), ['C', 'D']);
});
