// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireOwnerLock, confinedPath, ownerIdentity, privateDirectory, privateWrite } from '../../apps/connector/src/security.js';
import { Journal } from '../../apps/connector/src/journal.js';
import { main } from '../../apps/connector/src/main.js';

// This suite intentionally exercises the real Windows implementations. Its launcher
// supplies an isolated fixture root; it never selects a Router, pairs, or starts a channel.
if (process.platform !== 'win32') throw new Error('windows_platform_required');
const fixtureRoot = realpathSync(process.env.AIMO_PLATFORM_FIXTURES ?? '');
assert.equal(readFileSync(join(fixtureRoot, '.platform-owned'), 'utf8'), process.env.AIMO_PLATFORM_RUN_ID);
const fixture = (name: string) => mkdtempSync(join(fixtureRoot, name + '-'));

test('Windows private storage has exactly one protected current-owner access rule', () => {
  const directory = fixture('acl');
  try {
    privateDirectory(directory);
    const file = join(directory, 'sample.json');
    privateWrite(file, JSON.stringify({ probe: true }));
    const script = `$ErrorActionPreference='Stop'; $sid=$env:AIMO_PLATFORM_OWNER; $result=@(); foreach($p in @($env:AIMO_PLATFORM_DIRECTORY,$env:AIMO_PLATFORM_FILE)) { $acl=Get-Acl -LiteralPath $p; $rules=@($acl.Access); $result+=@{ protected=$acl.AreAccessRulesProtected; ruleCount=$rules.Count; allowOnly=(@($rules|Where-Object {$_.AccessControlType -ne 'Allow'}).Count -eq 0); sidMatches=(@($rules|Where-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid}).Count -eq 0); explicitOnly=(@($rules|Where-Object {$_.IsInherited}).Count -eq 0); fullControl=(@($rules|Where-Object {($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl}).Count -eq 0) } }; ConvertTo-Json -InputObject $result -Compress`;
    const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 20_000,
      env: { ...process.env, AIMO_PLATFORM_OWNER: ownerIdentity(), AIMO_PLATFORM_DIRECTORY: directory, AIMO_PLATFORM_FILE: file },
    })) as Array<Record<string, unknown>>;
    assert.equal(rows.length, 2);
    for (const row of rows) assert.deepEqual(row, { protected: true, ruleCount: 1, allowOnly: true, sidMatches: true, explicitOnly: true, fullControl: true });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Windows owner lock excludes a separate process and releases only its own temporary lock', () => {
  const directory = fixture('owner');
  let release: (() => void) | undefined;
  try {
    release = acquireOwnerLock(directory);
    const library = pathToFileURL(process.env.AIMO_PLATFORM_SECURITY_LIBRARY!).href;
    const childSource = `const { acquireOwnerLock }=await import(process.env.AIMO_PLATFORM_CHILD_LIBRARY); try { const release=acquireOwnerLock(process.env.AIMO_PLATFORM_CHILD_ROOT); release(); process.stdout.write('unexpected_acquired'); } catch(error) { process.stdout.write(error.code ?? 'unexpected_error'); }`;
    const childResult = execFileSync(process.execPath, ['--input-type=module', '--eval', childSource], {
      encoding: 'utf8', windowsHide: true, timeout: 30_000,
      env: { ...process.env, AIMO_PLATFORM_CHILD_LIBRARY: library, AIMO_PLATFORM_CHILD_ROOT: directory },
    });
    assert.equal(childResult, 'connector_already_running');
    release(); release = undefined;
    acquireOwnerLock(directory)();
  } finally { release?.(); rmSync(directory, { recursive: true, force: true }); }
});

test('Windows junctions cannot escape the explicitly managed execution directory', () => {
  const directory = fixture('junction');
  try {
    const managed = privateDirectory(join(directory, 'managed'));
    const other = privateDirectory(join(directory, 'other'));
    writeFileSync(join(other, 'outside.txt'), 'outside');
    symlinkSync(other, join(managed, 'escape'), 'junction');
    assert.throws(() => confinedPath(managed, '..', 'other', 'outside.txt'), { code: 'artifact_path_invalid' });
    assert.throws(() => confinedPath(managed, 'escape'), { code: 'artifact_path_invalid' });
    assert.throws(() => confinedPath(managed, 'escape', 'outside.txt'), { code: 'artifact_path_invalid' });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Windows SQLite retains pairing identity and a rejected constructor releases its file handle', () => {
  const directory = fixture('sqlite');
  const filename = join(directory, 'journal.sqlite');
  try {
    const first = new Journal(filename, 'windows-platform-original', true);
    first.cancel('cancel-before-submit');
    first.close();
    const reopened = new Journal(filename, 'windows-platform-original');
    assert.equal(reopened.get('cancel-before-submit')!.snapshot.dispatchState, 'suppressed');
    reopened.close();
    assert.throws(() => new Journal(filename, 'windows-platform-wrong'), { code: 'journal_identity_mismatch' });
    // Windows cannot unlink a database held open by a failed constructor. This is
    // part of the acceptance assertion, not cleanup whose failure may be ignored.
    rmSync(filename);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Windows Connector rejects invalid CLI commands before default storage, owner lock, or network setup', async () => {
  await assert.rejects(main(['__platform_invalid__']), { code: 'invalid_command' });
  await assert.rejects(main(['run', '--unknown-platform-option', 'value']), { code: 'invalid_argument' });
  await assert.rejects(main(['pair', '--data-dir']), { code: 'invalid_argument' });
});
