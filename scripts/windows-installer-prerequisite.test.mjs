// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// U.1 decision coverage for the x64 .NET 8 Desktop Runtime prerequisite.
// The decision core is dot-sourced into PowerShell with injected detect/acquire/install
// blocks, so every outcome is exercised without Windows, a download or an installer.
// Retained historical decision fixtures; production NSIS now calls compiled AiMo.Setup.
// These do not replace the compiled policy or Windows evidence U.2 requires.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const windows = join(root, 'deploy/workbench/windows');
const library = join(windows, 'installer-prerequisite.ps1');

function which(name) {
  return (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, name)).find(path => existsSync(path)) ?? null;
}

/** Find PowerShell, including a `dotnet tool` shim that needs an explicit runtime root. */
function resolveShell() {
  // Exercise the legacy script with its original engine on Windows, not an
  // unrelated pwsh from PATH. Production setup no longer invokes this script.
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    if (!systemRoot) return null;
    const native = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = { ...process.env };
    if (existsSync(native) && spawnSync(native, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { env, timeout: 15_000 }).status === 0)
      return { path: native, env };
    return null;
  }
  const env = { ...process.env }, dotnet = which('dotnet');
  if (!env.DOTNET_ROOT && dotnet) env.DOTNET_ROOT = dirname(realpathSync(dotnet));
  for (const candidate of [which('pwsh'), join(homedir(), '.dotnet/tools/pwsh')]) {
    if (candidate && existsSync(candidate) && spawnSync(candidate, ['-NoProfile', '-Command', 'exit 0'], { env }).status === 0) return { path: candidate, env };
  }
  return null;
}

const shell = resolveShell();
const missingShell = shell
  ? false
  : 'PowerShell is unavailable; install it with `dotnet tool install --global PowerShell` to run the prerequisite decision tests.';

/** Dot-source the decision core and return the JSON result of the scenario. */
function decide(script) {
  const result = spawnSync(shell.path, ['-NoProfile', '-NonInteractive', '-Command', `. '${library}'\n${script}`], { encoding: 'utf8', env: shell.env });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** Resolve with the given blocks and report both the status and the detection count. */
function resolvePrerequisite({ detect, acquire = '@{ Status = "ok"; Path = "C:\\scratch\\rt.exe" }', install = '@{ Exited = $true; ExitCode = 0; Log = "C:\\log.txt" }', installMissing = true }) {
  return decide(`
    $script:detected = 0
    $detect = { $script:detected++; ${detect} }
    $result = Resolve-DotnetPrerequisite -Detect $detect -Acquire { ${acquire} } -Install { param($p) ${install} } -InstallMissing:$${installMissing}
    $result.Detections = $script:detected
    $result | ConvertTo-Json -Compress`);
}

test('a real x64 Desktop Runtime entry is accepted and nothing is downloaded', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: '$true', acquire: 'throw "acquisition must not run"' });
  assert.equal(result.Status, 'present');
  assert.equal(result.ExitCode, 0);
  assert.equal(result.Detections, 1);
});

test('base, x86 and non-8.0 runtimes never impersonate the x64 Desktop Runtime', { skip: missingShell }, () => {
  const probe = lines => decide(`Test-DesktopRuntimeLines @(${lines.map(l => `'${l}'`).join(',')}) | ConvertTo-Json -Compress`);
  assert.equal(probe(['Microsoft.WindowsDesktop.App 8.0.31 [C:\\Program Files\\dotnet\\shared\\Microsoft.WindowsDesktop.App]']), true);
  assert.equal(probe([
    'Microsoft.AspNetCore.App 8.0.31 [C:\\Program Files\\dotnet\\shared\\Microsoft.AspNetCore.App]',
    'Microsoft.NETCore.App 8.0.31 [C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App]',
  ]), false, 'the base runtime alone is not the Desktop Runtime');
  assert.equal(probe(['Microsoft.WindowsDesktop.App 8.0.31 [C:\\Program Files (x86)\\dotnet\\shared\\Microsoft.WindowsDesktop.App]']), false, 'x86 must not satisfy an x64 requirement');
  assert.equal(probe(['Microsoft.WindowsDesktop.App 6.0.36 [C:\\Program Files\\dotnet\\shared\\Microsoft.WindowsDesktop.App]']), false);
  assert.equal(probe(['Microsoft.WindowsDesktop.App 8.0.31']), false, 'a bare directory listing is not a runtime manifest entry');
  assert.equal(probe([]), false);
});

test('a missing runtime without -InstallMissing reports missing and installs nothing', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: '$false', installMissing: false, acquire: 'throw "acquisition must not run"', install: 'throw "installation must not run"' });
  assert.equal(result.Status, 'missing');
  assert.equal(result.ExitCode, 3);
});

test('download and verification failures stay distinguishable and skip installation', { skip: missingShell }, () => {
  const failed = resolvePrerequisite({ detect: '$false', acquire: '@{ Status = "download-failed"; Message = "proxy refused" }', install: 'throw "installation must not run"' });
  assert.equal(failed.Status, 'download-failed');
  assert.equal(failed.ExitCode, 8);
  assert.match(failed.Message, /proxy refused/);

  const unsigned = resolvePrerequisite({ detect: '$false', acquire: '@{ Status = "verification-failed"; Message = "Microsoft prerequisite signature invalid" }', install: 'throw "installation must not run"' });
  assert.equal(unsigned.Status, 'verification-failed');
  assert.equal(unsigned.ExitCode, 9);

  const thrown = resolvePrerequisite({ detect: '$false', acquire: 'throw "network unreachable"', install: 'throw "installation must not run"' });
  assert.equal(thrown.Status, 'download-failed');
  assert.match(thrown.Message, /network unreachable/);
});

test('exit code 0 is confirmed by a fresh detection before the runtime counts as installed', { skip: missingShell }, () => {
  const installed = resolvePrerequisite({ detect: '$script:detected -gt 1' });
  assert.equal(installed.Status, 'installed');
  assert.equal(installed.ExitCode, 0);
  assert.equal(installed.Detections, 2, 'the vendor exit code alone must not be trusted');
  assert.equal(installed.VendorExitCode, 0);
  assert.equal(installed.Log, 'C:\\log.txt');
});

test('exit code 0 with an unobservable runtime fails the recheck instead of proceeding', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: '$false' });
  assert.equal(result.Status, 'recheck-failed');
  assert.equal(result.ExitCode, 7);
  assert.equal(result.VendorExitCode, 0);
  assert.match(result.Message, /C:\\log\.txt/, 'the vendor log stays reachable for diagnosis');

  const throwing = resolvePrerequisite({ detect: 'if ($script:detected -gt 1) { throw "dotnet runtime inspection failed" } else { $false }' });
  assert.equal(throwing.Status, 'recheck-failed');
});

test('3010 reports restart-required without demanding a recheck that only a reboot can pass', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: '$false', install: '@{ Exited = $true; ExitCode = 3010; Log = "C:\\log.txt" }' });
  assert.equal(result.Status, 'restart-required');
  assert.equal(result.ExitCode, 3010);
  assert.equal(result.VendorExitCode, 3010);
  assert.equal(result.Detections, 1, 'a restart-pending install must not be downgraded to a verification failure');
});

test('an installer that never exits is reported as a timeout, not retried or killed', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: '$false', install: '@{ Exited = $false; Log = "C:\\log.txt" }' });
  assert.equal(result.Status, 'timeout');
  assert.equal(result.ExitCode, 5);
  assert.equal(result.VendorExitCode, null, 'no exit code may be invented for a process that is still running');
  assert.equal(result.Detections, 1);
  assert.match(result.Message, /confirm its outcome/);
});

test('vendor failure exit codes are preserved rather than folded into a generic error', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: '$false', install: '@{ Exited = $true; ExitCode = 1603; Log = "C:\\log.txt" }' });
  assert.equal(result.Status, 'install-failed');
  assert.equal(result.ExitCode, 6);
  assert.equal(result.VendorExitCode, 1603);
});

test('a detection that cannot answer is an error, never an implicit absence or success', { skip: missingShell }, () => {
  const result = resolvePrerequisite({ detect: 'throw "dotnet runtime inspection failed"', acquire: 'throw "acquisition must not run"' });
  assert.equal(result.Status, 'detect-failed');
  assert.equal(result.ExitCode, 4);
});

test('only a satisfied prerequisite maps to the exit code that lets product replacement start', { skip: missingShell }, () => {
  const codes = decide('$PrerequisiteExitCodes | ConvertTo-Json -Compress');
  assert.deepEqual(Object.keys(codes).filter(status => codes[status] === 0).sort(), ['installed', 'present']);
  // The established contract the NSIS script and the transaction already branch on.
  assert.deepEqual(codes, {
    present: 0, installed: 0, busy: 2, missing: 3, 'detect-failed': 4, timeout: 5,
    'install-failed': 6, 'recheck-failed': 7, 'download-failed': 8, 'verification-failed': 9, 'restart-required': 3010,
  });
  const unknown = spawnSync(shell.path, ['-NoProfile', '-NonInteractive', '-Command', `. '${library}'; Get-PrerequisiteExitCode 'probably-fine'`], { encoding: 'utf8', env: shell.env });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown prerequisite status/);
});

test('the production entry pins its sources and callers advance only on success', () => {
  const preflight = readFileSync(join(windows, 'installer-preflight.ps1'), 'utf8');
  assert.match(preflight, /Resolve-DotnetPrerequisite -Detect \$detect -Acquire \$acquire -Install \$install/);
  // Each injected block runs in its own scope, so the block that imports the pins is
  // the only one allowed to read $RuntimePins; the rest read the published copy.
  assert.equal([...preflight.matchAll(/\$RuntimePins/g)].length, 1);
  assert.match(preflight, /\. \(Join-Path \$PSScriptRoot 'installer-download\.ps1'\)\n(?:.*\n)?\s*\$script:pins = \$RuntimePins/);
  assert.match(preflight, /Get-RuntimeDownload \$script:pins\.dotnet/, 'the acquisition uses the reviewed pins');
  assert.match(preflight, /\$script:pins\.dotnet\.version/);
  assert.match(preflight.slice(0, preflight.indexOf('$ErrorActionPreference')), /^param\(\[switch\]\$Uninstall, \[switch\]\$InstallMissing, \[ValidateRange\(0,180\)\]\[int\]\$WaitSeconds = 0\)/,
    'no parameter may redirect the download or skip a check');
  assert.doesNotMatch(preflight, /Stop-Process|-Force.*dotnet|SkipSignature/);

  // A prerequisite that is not satisfied must stop both callers before any file moves.
  const nsi = readFileSync(join(windows, 'AiMoOutput.nsi'), 'utf8');
  const preflightCall = nsi.indexOf('"$PLUGINSDIR\\AiMo.Setup.exe" preflight');
  const payload = nsi.indexOf('File /r /x node.exe');
  assert.ok(preflightCall > 0 && payload > preflightCall);
  assert.match(nsi.slice(preflightCall, payload), /StrCmp \$0 "3010" needsreboot[\s\S]*StrCmp \$0 "0" ready[\s\S]*Abort/);
  assert.match(nsi.slice(preflightCall, payload), /SetRebootFlag true[\s\S]*Quit/, 'a restart-required prerequisite quits instead of installing');

  // Both install and uninstall must carry the compiled helper and its dependencies.
  assert.doesNotMatch(nsi, /powershell|\.ps1|ExecutionPolicy/i);
  assert.equal([...nsi.matchAll(/!insertmacro ExtractSetupHelper/g)].length, 2);
  for (const dependency of ['AiMo.Setup.exe', 'AiMo.Setup.exe.config', 'AiMo.Common.dll', 'Newtonsoft.Json.dll'])
    assert.ok(nsi.includes(`File "${'${SETUP_HELPER}'}\\${dependency}"`), 'Missing compiled setup dependency: ' + dependency);

  const transaction = readFileSync(join(windows, 'installer-transaction.ps1'), 'utf8');
  const check = transaction.indexOf('installer-preflight.ps1"');
  assert.ok(check > 0);
  assert.match(transaction.slice(check), /^[^\n]*\n\s*if \(\$LASTEXITCODE -ne 0\) \{ throw 'Preflight failed' \}/);
  assert.ok(transaction.indexOf('Move-Item') > check, 'the transaction rechecks the prerequisite before it moves any directory');
});
