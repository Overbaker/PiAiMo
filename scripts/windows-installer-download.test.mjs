// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const windows = join(root, 'deploy/workbench/windows');
const pins = JSON.parse(readFileSync(join(windows, 'installer-runtimes.json')));

test('runtime lock names immutable official artifacts, exact sizes and strong digests', () => {
  assert.deepEqual(Object.keys(pins).sort(), ['dotnet', 'node']);
  assert.equal(pins.node.url, `https://nodejs.org/dist/v${pins.node.version}/win-x64/node.exe`);
  assert.equal(pins.dotnet.url, `https://builds.dotnet.microsoft.com/dotnet/WindowsDesktop/${pins.dotnet.version}/windowsdesktop-runtime-${pins.dotnet.version}-win-x64.exe`);
  for (const [name, pin] of Object.entries(pins)) {
    assert.match(pin.version, /^\d+\.\d+\.\d+$/);
    assert.ok(Number.isSafeInteger(pin.size) && pin.size > 0 && pin.size < 100 * 1024 * 1024);
    assert.equal(pin.algorithm, name === 'node' ? 'SHA256' : 'SHA512');
    assert.match(pin.hash, name === 'node' ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{128}$/);
  }
});

test('NSIS source excludes runtime binaries and prepares Node before the full transaction', () => {
  const nsi = readFileSync(join(windows, 'AiMoOutput.nsi'), 'utf8');
  assert.match(nsi, /File \/r \/x node\.exe "\$\{PAYLOAD\}\\\*"/);
  assert.doesNotMatch(nsi, /DOTNET_INSTALLER|File[^\n]*windowsdesktop-runtime\.exe/);
  const prepare = nsi.indexOf('"$PLUGINSDIR\\AiMo.Setup.exe" node');
  const transaction = nsi.indexOf('"$PLUGINSDIR\\AiMo.Setup.exe" install');
  assert.ok(prepare > 0 && transaction > prepare);
  assert.match(nsi.slice(prepare, transaction), /StrCmp \$0 "0" nodeReady[\s\S]*Abort/);
});

test('packager rejects a manifest-consistent but unpinned Node before invoking the compiler', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'aimo-runtime-negative-'));
  try {
    const runtime = join(fixture, 'lib/connector/runtime');
    mkdirSync(runtime, { recursive: true });
    const bytes = Buffer.from('MZ-not-the-reviewed-Node');
    writeFileSync(join(runtime, 'node.exe'), bytes);
    writeFileSync(join(fixture, 'SHA256SUMS'), createHash('sha256').update(bytes).digest('hex') + '  lib/connector/runtime/node.exe\n');
    const result = spawnSync(process.execPath, [join(root, 'scripts/package-windows-installer.mjs'), fixture, join(fixture, 'out.exe')], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Payload Node must match the pinned official download/);
  } finally { rmSync(fixture, { recursive: true, force: true }); }
});
