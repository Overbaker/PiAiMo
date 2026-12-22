// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { protectOwner, privateWrite, acquireOwnerLock } from '../src/security.js';

test('Windows owner protection writes DACL only on repeated directory, file and lock operations', context => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-dacl-test-'));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let directories = 0, files = 0;
  try {
    context.mock.method(childProcess, 'execFileSync', ((exe: string, args: string[], options: any) => {
      if (exe.endsWith('\\whoami.exe')) return '"fixture","S-1-5-21-100-200-300-1001"';
      const script = args[3]!;
      // This negative guard fails on the pre-fix production Set-Acl command.
      assert.doesNotMatch(script, /\b(?:Get-Acl|Set-Acl|SetOwner|SetGroup|SetAuditRule)\b/);
      assert.match(script, /\$acl=New-Object System.Security.AccessControl.(DirectorySecurity|FileSecurity)/);
      assert.match(script, /\[System.IO.(Directory|File)\]::SetAccessControl\(\$p,\$acl\)/);
      assert.match(script, /SetAccessRuleProtection\(\$true,\$false\)/);
      assert.equal(options.timeout, 15_000);
      assert.ok(options.env.AIMO_ACL_TARGET.startsWith(root));
      if (script.includes('DirectorySecurity')) directories++; else files++;
      return Buffer.alloc(0);
    }) as typeof childProcess.execFileSync);
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    protectOwner(root, true); protectOwner(root, true);
    const file = join(root, 'fixture.json'); writeFileSync(file, '{}');
    protectOwner(file); protectOwner(file);
    privateWrite(file, '{"updated":true}');
    acquireOwnerLock(join(root, 'owner'))();
    assert.ok(directories >= 4 && files >= 6);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    context.mock.restoreAll(); syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});
