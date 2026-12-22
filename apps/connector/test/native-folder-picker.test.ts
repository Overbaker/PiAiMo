// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateNativeFolderRequest, pickProjectFolder, isNativeFolderPickerAvailable, type NativeFolderRequest } from '../src/folder-authorization/native-picker.js';
const now = 1_700_000_000_000;
const request: NativeFolderRequest = { requestId: 'request-1', principalId: 'owner', projectId: 'project-a', projectName: '项目 A', deviceId: 'computer-1', deviceName: '电脑', permission: 'read', expiresAt: now + 60_000 };

test('native request validation rejects expired, oversized and misleading identity fields', () => {
  validateNativeFolderRequest(request, now);
  validateNativeFolderRequest({ ...request, pathHint: 'D:\\project' }, now);
  for (const bad of [ { expiresAt: now }, { expiresAt: now + 300_001 }, { permission: 'admin' },
    { pathHint: 'relative/path' }, { pathHint: '\\relative' }, { pathHint: 'C:\\ok\nother' }, { principalId: '' }, { projectName: 'Project\nOther owner' }, { deviceName: '\u202Eevil' }, { projectId: 'a'.repeat(201) } ]) {
    assert.throws(() => validateNativeFolderRequest({ ...request, ...bad } as NativeFolderRequest, now));
  }
});

test('missing native package fails closed and cancellation does not launch a helper', async () => {
  const fresh = { ...request, expiresAt: Date.now() + 60_000 };
  assert.deepEqual(await pickProjectFolder(fresh, { signal: AbortSignal.abort() }), { status: 'cancelled' });
  if (process.platform !== 'win32') {
    assert.equal(isNativeFolderPickerAvailable(), false);
    assert.deepEqual(await pickProjectFolder(fresh), { status: 'unavailable', reason: 'native_helper_unavailable' });
  }
});

// Guard the cross-language owner/session and executable selection boundary; weakening any
// assertion below must fail even on Linux where the Windows desktop cannot be simulated.
export function assertNativeBoundary(source: string, adapter: string): void {
  for (const guard of ['info.ParentPid.ToInt64() != parentPid', 'parent.SessionId != self.SessionId',
    '!owner.User.Equals(current.User)', 'OpenInputDesktop(0, false, 1)', 'args.Length != 0', '[STAThread]']) assert.ok(source.includes(guard), guard);
  for (const guard of ["join(packageRoot, 'AiMo.FolderAccess.exe')", "identity.sha256 !== createHash('sha256')", 'receipt.nonce !== nonce', 'shell: false']) assert.ok(adapter.includes(guard), guard);
}
test('owner/session/fixed-path guards detect deliberately weakened boundaries', () => {
  const source = readFileSync(new URL('../../../AiMo.FolderAccess/Program.cs', import.meta.url), 'utf8');
  const adapter = readFileSync(new URL('../src/folder-authorization/native-picker.ts', import.meta.url), 'utf8');
  assertNativeBoundary(source, adapter);
  assert.throws(() => assertNativeBoundary(source.replace('!owner.User.Equals(current.User)', 'false'), adapter));
  assert.throws(() => assertNativeBoundary(source, adapter.replace("join(packageRoot, 'AiMo.FolderAccess.exe')", 'request.executable')));
  assert.throws(() => assertNativeBoundary(source, adapter.replace('receipt.nonce !== nonce', 'false')));
});
