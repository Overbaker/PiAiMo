// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { rejectFaultInjectionBuild } from './windows-setup-build-guard.mjs';
import { readFileSync } from 'node:fs';

test('fault build marker is refused in both metadata encodings', () => {
  for (const encoding of ['utf8', 'utf16le'])
    assert.throws(() => rejectFaultInjectionBuild(Buffer.concat([Buffer.from('MZ'), Buffer.from('AIMO_SETUP_FAULT_INJECTION_BUILD', encoding)])), /never be packaged/);
  assert.doesNotThrow(() => rejectFaultInjectionBuild(Buffer.from('MZ ordinary helper')));
});

test('packager checks helper bytes before invoking NSIS', () => {
  const source = readFileSync(new URL('./package-windows-installer.mjs', import.meta.url), 'utf8');
  const check = source.indexOf('rejectFaultInjectionBuild(bytes)');
  assert.ok(check >= 0 && check < source.indexOf("execFileSync('makensis'"));
});
