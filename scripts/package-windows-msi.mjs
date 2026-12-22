// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Wraps a built AiMoOutput-Setup.exe into the managed-deployment MSI (deploy/workbench/windows/AiMoOutput.wxs).
// Usage: node scripts/package-windows-msi.mjs <AiMoOutput-Setup.exe> <out.msi> <release-version>
// Requires wixl/msiinfo (msitools) and the AiMo.Setup helper built by package-windows-installer.mjs.
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { rejectFaultInjectionBuild } from './windows-setup-build-guard.mjs';

// MSI ProductVersion fields are limited to 255.255.65535: 2026.10.26.5 -> 26.10.2605 keeps release order.
export function msiVersion(release) {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})\.(\d{1,2})$/.exec(release);
  if (!match) throw new Error('Release version must be YYYY.M.D.N with N < 100: ' + release);
  const [year, month, day, sequence] = match.slice(1).map(Number);
  if (year < 2000 || year > 2255 || month < 1 || month > 12 || day < 1 || day > 31) throw new Error('Release version out of MSI range: ' + release);
  return `${year - 2000}.${month}.${day * 100 + sequence}`;
}

// Deterministic per-release component identity (UUID v5-style from SHA-1), so rebuilding a release yields the same MSI tables.
export function componentGuid(release) {
  const bytes = createHash('sha1').update('aimo-msi-deployment-component:' + release).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex').toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function main() {
  const [setup, output, release] = process.argv.slice(2).map((value, index) => index < 2 ? resolve(value) : value);
  if (!setup || !output || !release) throw new Error('Usage: package-windows-msi.mjs <AiMoOutput-Setup.exe> <out.msi> <release-version>');
  const root = resolve(import.meta.dirname, '..');
  const helper = join(root, '.aimo-build/setup/net48');
  for (const name of ['AiMo.Setup.exe', 'AiMo.Common.dll', 'Newtonsoft.Json.dll', 'AiMo.Setup.exe.config']) {
    if (!existsSync(join(helper, name))) throw new Error('Build the installer first; missing setup helper ' + name);
    if (name.endsWith('.config')) continue;
    const bytes = readFileSync(join(helper, name));
    rejectFaultInjectionBuild(bytes);
    if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new Error('Setup helper is not a PE file: ' + name);
  }
  const setupBytes = readFileSync(setup);
  if (setupBytes[0] !== 0x4d || setupBytes[1] !== 0x5a) throw new Error('Installer is not a PE file: ' + setup);
  // The NSIS version resource carries the release (VIProductVersion/ProductVersion); the MSI version must describe the same installer.
  if (!setupBytes.includes(Buffer.from('ProductVersion\0\0' + release, 'utf16le')) && !setupBytes.includes(Buffer.from('ProductVersion\0' + release, 'utf16le')))
    throw new Error('Installer version resource does not name release ' + release);
  execFileSync('wixl', ['-a', 'x64', '-D', 'MsiVersion=' + msiVersion(release), '-D', 'ReleaseVersion=' + release, '-D', 'ComponentGuid=' + componentGuid(release), '-D', 'SetupExe=' + setup, '-D', 'Helper=' + helper,
    '-o', output, join(root, 'deploy/workbench/windows/AiMoOutput.wxs')], { stdio: ['ignore', 'inherit', 'inherit'] });
  // wixl ignores unsupported attributes with a warning; verify the tables the deployment relies on.
  const actions = execFileSync('msiinfo', ['export', output, 'CustomAction'], { encoding: 'utf8' });
  for (const line of ['InstallAiMo\t3090\tSetupExe\t/S /NOPREREQ [AIMODRIVESARG] [AIMODIRARG]', 'UninstallAiMo\t3090\tHelperExe\tuninstall "[AIMOINSTALLEDDIR]"'])
    if (!actions.includes(line)) throw new Error('MSI custom action missing or changed: ' + line.split('\t')[0]);
  const sequence = Object.fromEntries(execFileSync('msiinfo', ['export', output, 'InstallExecuteSequence'], { encoding: 'utf8' })
    .split(/\r?\n/).slice(3).map(line => line.split('\t')).filter(row => row.length === 3).map(([action, , number]) => [action, Number(number)]));
  const between = (action, after, before) => sequence[action] > sequence[after] && sequence[action] < sequence[before];
  if (!between('UninstallAiMo', 'InstallInitialize', 'RemoveFiles') || !between('InstallAiMo', 'InstallFiles', 'InstallFinalize') ||
    !between('RemoveExistingProducts', 'InstallInitialize', 'InstallAiMo') || !between('SetDrivesArg', 'InstallValidate', 'InstallInitialize') || !between('SetDirArg', 'InstallValidate', 'InstallInitialize'))
    throw new Error('MSI custom actions are sequenced outside their transaction window: ' + JSON.stringify(sequence));
  const summary = execFileSync('msiinfo', ['suminfo', output], { encoding: 'utf8' });
  if (!/Template: x64;1033/.test(summary)) throw new Error('MSI must target x64');
  console.log(createHash('sha256').update(readFileSync(output)).digest('hex'));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
