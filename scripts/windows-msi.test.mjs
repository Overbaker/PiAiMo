// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { componentGuid, msiVersion } from './package-windows-msi.mjs';

const root = resolve(import.meta.dirname, '..');
const wxs = readFileSync(join(root, 'deploy/workbench/windows/AiMoOutput.wxs'), 'utf8');

test('MSI versions stay within MSI limits and preserve release order', () => {
  assert.equal(msiVersion('2026.10.26.5'), '26.10.2605');
  assert.equal(msiVersion('2026.9.10.3'), '26.9.1003');
  const ordered = ['2026.9.30.1', '2026.10.1.1', '2026.10.26.5', '2026.10.26.12', '2026.12.31.99', '2027.1.1.1'].map(msiVersion)
    .map(value => value.split('.').map(Number));
  for (let index = 1; index < ordered.length; index++) {
    const [a, b] = [ordered[index - 1], ordered[index]];
    assert.ok(a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2]))), `${a} < ${b}`);
  }
  for (const bad of ['2026.10.26.100', '1999.1.1.1', '2026.13.1.1', '2026.10.26']) assert.throws(() => msiVersion(bad));
});

test('MSI only wraps the transactional installer and never uninstalls AiMo during an upgrade', () => {
  assert.match(wxs, /UpgradeCode="5E0B7C4A-2B8F-4C55-9A0E-AE1D2C3B4F60"/);
  assert.match(wxs, /<MajorUpgrade AllowSameVersionUpgrades="yes" /);
  assert.match(wxs, /<RemoveExistingProducts Sequence="1501" \/>/);
  // Windows Installer refuses UTF-8 (65001) databases with error 1620; package text stays ASCII.
  assert.match(wxs, /Codepage="1252"/);
  assert.ok(/^[\x00-\x7f]*$/.test(wxs), 'MSI source must be ASCII');
  assert.match(wxs, /InstallScope="perMachine"/);
  assert.match(wxs, /<CustomAction Id="InstallAiMo" FileKey="SetupExe" ExeCommand="\/S \/NOPREREQ \[AIMODRIVESARG\] \[AIMODIRARG\]" Execute="deferred" Impersonate="no" Return="check" \/>/);
  assert.match(wxs, /<CustomAction Id="UninstallAiMo" FileKey="HelperExe" ExeCommand="uninstall &quot;\[AIMOINSTALLEDDIR\]&quot;" Execute="deferred" Impersonate="no" Return="check" \/>/);
  assert.match(wxs, /<Custom Action="UninstallAiMo" Sequence="3490">REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE AND AIMOINSTALLEDDIR<\/Custom>/);
  assert.match(wxs, /<Custom Action="InstallAiMo" Sequence="4010">NOT Installed AND NOT REMOVE<\/Custom>/);
  // Interactive double-clicks go to the EXE (it shows progress); silent IT installs and uninstalls are allowed.
  assert.match(wxs, /<Condition Message="AiMoOutput\.msi is for IT deployment:[^"]*AiMoOutput-Setup\.exe[^"]*">UILevel &lt; 4 OR Installed<\/Condition>/);
  // Optional settings become switches only when set: an empty /DRIVES= is refused by the installer.
  assert.match(wxs, /<Custom Action="SetDrivesArg" Sequence="1410">DRIVES<\/Custom>/);
  assert.match(wxs, /<Custom Action="SetDirArg" Sequence="1411">INSTALLDIR<\/Custom>/);
  assert.doesNotMatch(wxs, /powershell|pwsh|cmd\.exe/i);
});

test('each release installs its deployment files under its own directory and component identity', () => {
  assert.match(wxs, /<Directory Id="DEPLOYDIR" Name="\$\(var.ReleaseVersion\)">/);
  assert.match(wxs, /<Component Id="Deployment" Guid="\$\(var.ComponentGuid\)"/);
  assert.match(wxs, /<Property Id="REINSTALLMODE" Value="amus" \/>/);
  assert.equal(componentGuid('2026.10.26.5'), componentGuid('2026.10.26.5'));
  assert.notEqual(componentGuid('2026.10.26.5'), componentGuid('2026.10.26.6'));
  assert.match(componentGuid('2026.10.26.5'), /^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
});

test('managed installs only check the .NET prerequisite and never start its installer inside the MSI transaction', () => {
  const nsi = readFileSync(join(root, 'deploy/workbench/windows/AiMoOutput.nsi'), 'utf8');
  const program = readFileSync(join(root, 'AiMo.Setup/Program.cs'), 'utf8');
  assert.match(nsi, /\$\{GetOptions\} \$0 "\/NOPREREQ" \$1\s*\$\{IfNot\} \$\{Errors\}\s*StrCpy \$PreflightArg " --require-prerequisites"/);
  assert.match(nsi, /"\$PLUGINSDIR\\AiMo\.Setup\.exe" preflight\$PreflightArg'/);
  assert.match(program, /case "preflight" when preflight: CheckBusy\(180\); return args\.Length == 1 \? EnsureDesktop\(\) : RequireDesktop\(\);/);
  const require = program.slice(program.indexOf('private static int RequireDesktop()'), program.indexOf('private static int EnsureDesktop()'));
  assert.match(require, /throw new SetupFailure\(12,/);
  assert.doesNotMatch(require, /Download|Process\.Start|windowsdesktop-runtime/);
});
