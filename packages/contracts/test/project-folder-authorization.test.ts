// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/validate.js';

const authorization = { authorizationId: 'consent', principalId: 'owner', projectId: 'project', projectName: 'Design', deviceId: 'device', readOnly: true, connectionEpoch: 'epoch', createdAt: '2026-10-22T10:00:00Z', expiresAt: '2026-10-22T10:05:00Z', status: 'requested' };
test('folder request and command bind the full authority independently of runtime', () => {
  const command = { action: 'request', requestId: 'transport', principalId: 'owner', projectId: 'project', authorization };
  assert.doesNotThrow(() => assertContract('FolderAuthorizationCommand', command));
  assert.doesNotThrow(() => assertContract('FolderAuthorizationCommand', { ...command, pathHint: 'D:\\Design' }));
  for (const key of ['principalId', 'projectId', 'authorization']) assert.throws(() => assertContract('FolderAuthorizationCommand', { ...command, [key]: undefined }));
  assert.throws(() => assertContract('FolderAuthorizationCommand', { ...command, execute: 'grant-any-path' }));
  assert.throws(() => assertContract('FolderAuthorizationCommand', { ...command, authorization: { ...authorization, pathHint: 'D:\\Design' } }));
  assert.doesNotThrow(() => assertContract('FolderAuthorizationCommand', { action: 'commit', requestId: 'transport', principalId: 'owner', projectId: 'project', authorizationId: 'consent' }));
  assert.throws(() => assertContract('FolderAuthorizationCommand', { action: 'commit', requestId: 'transport', principalId: 'owner', projectId: 'project' }));
});
test('browser creates only a consent candidate; final receipt contains no absolute path', () => {
  const input = { requestId: 'once', deviceId: 'device', readOnly: false, pathHint: 'D:\\Design' };
  assert.doesNotThrow(() => assertContract('ProjectFolderAuthorizationCreate', input));
  assert.throws(() => assertContract('ProjectFolderAuthorizationCreate', { ...input, pathHint: 'x'.repeat(4097) }));
  assert.throws(() => assertContract('ProjectFolderAuthorizationCreate', { ...input, principalId: 'another-owner' }));
  const workspace = { principalId: 'owner', projectId: 'project', deviceId: 'device', workspaceId: 'grant', grantRevision: 1, label: 'Design', readOnly: false, enabled: true, availability: 'available' };
  assert.doesNotThrow(() => assertContract('FolderAuthorizationRequest', { ...authorization, status: 'authorized', workspace }));
  assert.throws(() => assertContract('FolderAuthorizationRequest', { ...authorization, status: 'authorized', workspace: { ...workspace, path: 'D:\\Design' } }));
  assert.throws(() => assertContract('ProjectFolderGrant', { ...workspace, grantRevision: 0 }));
});
test('folder default and revocation carry CAS versions and cannot select another device implicitly', () => {
  assert.doesNotThrow(() => assertContract('ProjectFolderDefaultUpdate', { workspaceId: null, expectedRevision: 0 }));
  assert.throws(() => assertContract('ProjectFolderDefaultUpdate', { workspaceId: 'folder' }));
  assert.throws(() => assertContract('ProjectFolderRevoke', { expectedRevision: -1 }));
  assert.throws(() => assertContract('ProjectFolderDefaultUpdate', { workspaceId: 'folder', expectedRevision: 1, deviceId: 'other' }));
});
