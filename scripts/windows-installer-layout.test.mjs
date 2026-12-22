// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = name => readFileSync(join(root, name), 'utf8');

test('optional shortcut warning is successful installation with a direct ordinary-user launch path', () => {
  const nsi = read('deploy/workbench/windows/AiMoOutput.nsi');
  assert.match(nsi, /StrCmp \$0 "20" shortcutSkipped[\s\S]*StrCmp \$0 "0" 0 failed/);
  assert.match(nsi, /shortcutSkipped:[\s\S]*MessageBox MB_ICONINFORMATION[\s\S]*SetErrorLevel 0[\s\S]*Goto done/);
  assert.match(nsi, /MUI_FINISHPAGE_TEXT "\$\(L_FinishText\)"/);
  assert.match(nsi, /LangString L_FinishText \$\{LANG_ENGLISH\}[^\n]*normal Windows account[^\n]*\$INSTDIR\\AiMo.Launcher.exe/);
  assert.match(nsi, /LangString L_FinishText \$\{LANG_SIMPCHINESE\}[^\n]*普通 Windows 账户[^\n]*\$INSTDIR\\AiMo.Launcher.exe/);
  assert.doesNotMatch(nsi, /Delete "\$SMPROGRAMS/);
  assert.match(nsi, /uninstall "\$INSTDIR"/);
});

test('new installs default to system-resolved 64-bit Program Files, not ProgramData or a hardcoded system drive', () => {
  const nsi = read('deploy/workbench/windows/AiMoOutput.nsi');
  const defaults = [...nsi.matchAll(/^InstallDir\s+(.+)$/gm)].map(match => match[1]);
  assert.deepEqual(defaults, ['"$PROGRAMFILES64\\AiMoOutput"']);
  assert.doesNotMatch(defaults.join('\n'), /ProgramData|[A-Za-z]:\\/i);
});

test('existing installation location and legacy D drive remain discovery inputs, not automatic migration sources', () => {
  const nsi = read('deploy/workbench/windows/AiMoOutput.nsi');
  assert.match(nsi, /InstallDirRegKey HKLM "Software\\AiMoOutput" "InstallDir"/);
  assert.match(nsi, /ReadRegStr \$0 HKLM "Software\\AiMoOutput" "InstallDir"/);
  assert.match(nsi, /IfFileExists "D:\\AiMoOutput\\AiMo.Launcher.exe"/);
  assert.match(nsi, /StrCpy \$INSTDIR "D:\\AiMoOutput"/);
});

test('private Connector state and user update cache stay separate from the machine program root', () => {
  assert.match(read('apps/connector/src/main.ts'), /join\(homedir\(\), '\.aimo', 'connector'\)/);
  assert.match(read('AiMo.Launcher/UpdateCheck.cs'), /GetFolderPath\(Environment.SpecialFolder.LocalApplicationData\)/);
  assert.doesNotMatch(read('deploy/workbench/windows/installer-transaction.ps1'), /Join-Path \$Destination ['"](?:pairing|journal|\.aimo)/i);
});

test('Launcher checks for updates without downloading an installer it cannot hand off yet', () => {
  // Until the protected install handoff (U.10/U.12) exists, a cached installer has no consumer.
  const check = read('AiMo.Launcher/UpdateCheck.cs');
  assert.match(check, /FindSignedAsync/);
  assert.doesNotMatch(check, /CopyVerifiedAsync|AiMoOutput-Setup\.exe|FileStream/);
  assert.doesNotMatch(read('AiMo.Launcher/MainWindow.xaml.cs'), /runas|\.Path\b/);
});

test('user shortcuts target the signed-in user without elevating AiMo or touching folder ACLs', () => {
  const nsi = read('deploy/workbench/windows/AiMoOutput.nsi');
  // Only after the product transaction committed, and never fatal.
  assert.match(nsi, /done:[\s\S]*"\$PLUGINSDIR\\AiMo\.Setup\.exe" user-shortcuts "\$INSTDIR"[\s\S]*SetErrorLevel 0/);
  // The Router pipe is ACL'd to the account that starts it: the elevated installer never starts AiMo itself.
  // The finish page may start the Launcher only through explorer.exe (the desktop user's ordinary token), never directly
  // from this elevated process; its choices travel through an HKLM request the Launcher honours once per user.
  assert.match(nsi, /MUI_FINISHPAGE_RUN_FUNCTION FinishRun/);
  assert.match(nsi, /MUI_FINISHPAGE_SHOWREADME_FUNCTION FinishShortcuts/);
  assert.match(nsi, /Exec '"\$WINDIR\\explorer\.exe" "\$INSTDIR\\AiMo\.Launcher\.exe"'/);
  assert.doesNotMatch(nsi, /Exec(Wait|Shell)?\s+'?"?\$INSTDIR\\AiMo\.Launcher/);
  assert.doesNotMatch(nsi, /MUI_FINISHPAGE_RUN "|MUI_FINISHPAGE_RUN_PARAMETERS/);
  assert.match(nsi, /WriteRegStr HKLM "Software\\AiMo\\LauncherRequest" "CreatedUtc"/);
  assert.doesNotMatch(nsi.slice(nsi.indexOf('Section "Uninstall"')), /DeleteReg/);
  const cleanup = read('AiMo.Setup/Cleanup.cs');
  assert.match(cleanup, /RegistryHive\.LocalMachine, RegistryView\.Registry64/);
  assert.match(cleanup, /DeleteSubKeyTree\(@"Software\\AiMo\\LauncherRequest", false\)/);
  assert.match(cleanup, /parent\.SubKeyCount == 0 && parent\.ValueCount == 0/);
  assert.match(cleanup, /if \(empty\) machine\.DeleteSubKey\(@"Software\\AiMo", false\)/);
  // Both initial cleanup and retry after backup deletion must remove the request before done.
  assert.equal([...cleanup.matchAll(/RemoveLauncherRequest\(\);\s*journal\.Save\("done"\)/g)].length, 2);
  const launcher = read('AiMo.Launcher/LauncherShortcuts.cs'), app = read('AiMo.Launcher/App.xaml.cs');
  assert.match(launcher, /if \(IsElevated\(\)\) throw/);
  assert.match(launcher, /DateTime\.UtcNow - at <= Validity/);
  assert.match(launcher, /Registry\.CurrentUser\.CreateSubKey\(UserKey\)/);
  assert.match(app, /SetupRequest\.Fresh\(\) && \(elevated \|\| LauncherShortcuts\.IsDesktopUser\(\) == false\)/);
  assert.match(app, /elevated \? null : SetupRequest\.TakePending\(\)/);
  assert.match(launcher, /if \(!Acquire\(gate\)\) return/);
  assert.match(launcher, /if \(!LauncherShortcuts\.Acquire\(gate\)\) return null/);
  assert.match(launcher, /GetShellWindow\(\)/);
  assert.match(launcher, /RunsAsAdministrator\(temporary\)\) throw/);
  // Elevated "current user" is the administrator under over-the-shoulder UAC.
  assert.doesNotMatch(nsi, /\$DESKTOP|SetShellVarContext current/);
  const setup = read('AiMo.Setup/UserShortcuts.cs');
  assert.match(setup, /Win32_Process WHERE Name = 'explorer\.exe'/);
  assert.match(setup, /RegistryHive\.Users/);
  assert.match(setup, /RunAsUserFlag\) != 0\) throw/);
  assert.match(setup, /FileMode\.CreateNew/);
  assert.doesNotMatch(setup, /SpecialFolder\.(Desktop|DesktopDirectory|Programs|StartMenu)\b|ExpandEnvironmentVariables|SetAccessRuleProtection\(true, false\);\s*acl\.SetOwner\(user/);
  assert.doesNotMatch(setup, /Directory\.SetAccessControl/);
});

test('the Launcher redirects a stale per-user Rhino plug-in registration to this installation, never as an elevated user', () => {
  // Rhino prefers HKCU over Setup's HKLM registration; only the user's own Launcher can reach that hive.
  const repair = read('AiMo.Launcher/RhinoPluginRegistration.cs'), app = read('AiMo.Launcher/App.xaml.cs');
  assert.match(repair, /const string PluginId = "38d7b5db-b410-4490-b7b3-6bd7c21dfd0a"/);
  assert.match(repair, /Registry\.CurrentUser/);
  assert.doesNotMatch(repair, /LocalMachine/);
  assert.match(repair, /Path\.GetFileName\(current\), "AiMo\.Rhino\.rhp"/);
  assert.match(repair, /\("7\.0", "net48"\), \("8\.0", "net8"\)/);
  assert.match(app, /elevated \? Array\.Empty<string>\(\) : RhinoPluginRegistration\.Repair\(AppContext\.BaseDirectory\)/);
});

test('host capture toolbar ships in the hashed payload and assigns no keyboard binding', () => {
  const rui = read('deploy/workbench/windows/AiMo.rui');
  assert.match(rui, /<script>! _AiMoSend<\/script>/);
  assert.match(rui, /<button_text><locale_1033>AiMoSend/);
  const packaging = read('scripts/package-windows-workbench.mjs');
  assert.match(packaging, /cpSync\(join\(root, 'deploy\/workbench\/windows\/AiMo.rui'\), join\(output, 'AiMo.rui'\)\)/);
  assert.ok(packaging.indexOf("join(output, 'AiMo.rui')") < packaging.indexOf('const hashes ='));
  const command = read('AiMo.Rhino/Main/AiMoSendCommand.cs');
  assert.match(command, /CommandAliasList.Add\("AiMoSend", "! _AiMoSend"\)/);
  assert.match(command, /Style.NotUndoable/);
  assert.match(command, /CommandEnglishName != "ViewCaptureToClipboard"/);
  assert.doesNotMatch(command, /RegisterHotKey|SetWindowsHookEx|KeyboardSettings|SetShortcut|BeginUndoRecord|\.Select\(/);
  assert.doesNotMatch(read('apps/connector/src/capture-inbox.ts'), /RegisterHotKey|SetWindowsHookEx/);
  assert.doesNotMatch(read('deploy/workbench/windows/AiMoOutput.nsi'), /RegisterHotKey|SetWindowsHookEx/);
  assert.match(read('AiMo.Common/Capture/host-capture.text.ts'), /Ctrl\+Win\+A/);
  assert.match(read('AiMo.Launcher/MainWindow.xaml.cs'), /ConnectionHint.ToolTip = LauncherText.SendBindingHint/);
});

test('capture hotkey stays in the Rhino UI window with validated configurable chords and a conflict fallback', () => {
  const hotkey = read('AiMo.Rhino/Main/CaptureHotkey.cs');
  const choice = read('AiMo.Common/Capture/CaptureHotkeyChoice.cs');
  assert.match(choice, /DefaultCombination = "Ctrl\+Shift\+C"/);
  assert.match(choice, /FallbackCombinations = \{ "Ctrl\+Win\+A", "Ctrl\+Shift\+Win\+A" \}/);
  assert.match(choice, /win32Error != 1409\) yield break/);
  assert.match(hotkey, /CaptureHotkeyChoice.TryParse\(PreferredCombination/);
  assert.match(hotkey, /FallbacksAfter\(firstError\)/);
  assert.match(hotkey, /MOD_NOREPEAT = 0x4000/);
  assert.match(hotkey, /RegisterHotKey\(Handle, HotkeyId, choice.Modifiers \| MOD_NOREPEAT, choice.Key\)/);
  assert.match(hotkey, /UnregisterHotKey\(Handle, HotkeyId\)/);
  assert.match(hotkey, /WM_HOTKEY = 0x0312/);
  assert.match(hotkey, /Task.Run[\s\S]*RhinoApp.InvokeOnUiThread/);
  assert.match(hotkey, /RhinoApp.InvokeRequired/);
  assert.match(hotkey, /Parent = IntPtr.Zero, Style = 0/);
  assert.match(hotkey, /RhinoApp.Closing/);
  assert.match(hotkey, /Settings.GetBool\(Setting, true\)/);
  assert.match(hotkey, /Settings.SetBool\(Setting, enabled\)/);
  assert.match(hotkey, /Settings.SetString\(CombinationSetting, choice.Combination\)/);
  assert.match(hotkey, /NotifyIcon/);
  assert.match(hotkey, /ShowBalloonTip/);
  assert.match(hotkey, /notification\?\.Dispose\(\)/);
  assert.doesNotMatch(hotkey, /MessageBox\.Show|new IntPtr\(-3\)/);
  assert.match(read('AiMo.Rhino/AiMoPlugin.cs'), /CaptureHotkey.Start\(\)/);
  const command = read('AiMo.Rhino/Main/AiMoSendCommand.cs');
  assert.match(command, /RhinoApp.WriteLine\(CaptureHotkey.Status\)/);
  assert.match(command, /StringOptionValue/);
  assert.match(command, /CaptureHotkeyChoice.TryParse/);
  for (const directory of ['AiMo.Rhino', 'AiMo.Launcher', 'apps/connector/src', 'deploy/workbench/windows']) {
    for (const name of readdirSync(join(root, directory), { recursive: true })) {
      if (!/\.(?:cs|ts|mjs|nsi)$/.test(name) || /(?:^|[\/])(?:obj|bin|generated)[\/]/.test(name)) continue;
      const source = read(`${directory}/${name}`);
      assert.doesNotMatch(source, /SetWindowsHookEx/, name);
      if (`${directory}/${name}` !== 'AiMo.Rhino/Main/CaptureHotkey.cs') assert.doesNotMatch(source, /RegisterHotKey/, name);
    }
  }
});

test('Launcher code never loads Newtonsoft.Json, which the install root does not ship', () => {
  // 2026.10.16.1 crashed at startup: the Launcher called HostCaptureText, which parses its copy with Newtonsoft.
  for (const name of readdirSync(join(root, 'AiMo.Launcher')).filter(file => file.endsWith('.cs'))) {
    assert.doesNotMatch(read(`AiMo.Launcher/${name}`), /Newtonsoft|ControlJson|HostCaptureText|AiMo\.Common\.Capture/, name);
  }
});

function sandboxSetupSources() {
  return {
    install: read('AiMo.Setup/Transaction.cs'),
    uninstall: read('AiMo.Setup/UninstallTransaction.cs'),
    runtime: read('AiMo.Setup/SandboxRuntime.cs'),
  };
}

function assertSandboxSetup({ install, uninstall, runtime }) {
  const commit = install.indexOf('journal.Save("committed");');
  const hook = install.indexOf('SandboxRuntime.Install(destination);');
  const rollback = install.indexOf('try { Recovery.Run(id); }');
  assert.ok(commit >= 0 && rollback > commit && hook > rollback, 'sandbox install must follow commit and rollback block');
  assert.equal(install.split('SandboxRuntime.Install(destination);').length, 2);
  const drives = install.indexOf('SandboxRuntime.InitializeAllowedWorkspaceDrives(allowedDrives);');
  assert.ok(drives > rollback && drives < hook, 'drive defaults must follow commit and precede sandbox installation');
  assert.equal(install.split('SandboxRuntime.InitializeAllowedWorkspaceDrives(allowedDrives);').length, 2);
  assert.match(install, /try \{ SandboxRuntime.InitializeAllowedWorkspaceDrives\(allowedDrives\); \}\s*catch \(Exception error\) \{ SandboxRuntime.Log\("setup_warning: allowed-workspace-drives; " \+ error.Message\); \}/);
  const initialize = runtime.slice(runtime.indexOf('internal static void InitializeAllowedWorkspaceDrives(string? chosen)'), runtime.indexOf('internal static void Install('));
  assert.match(initialize, /RegistryHive.LocalMachine, RegistryView.Registry64/);
  assert.match(initialize, /machine.CreateSubKey\(ProductKey\)/);
  assert.match(initialize, /if \(key.GetValue\("AllowedWorkspaceDrives", null, RegistryValueOptions.DoNotExpandEnvironmentNames\) != null\)\s*\{\s*Log\("AllowedWorkspaceDrives: existing value preserved."\);\s*return;\s*\}\s*key.SetValue\("AllowedWorkspaceDrives", "C,D", RegistryValueKind.String\);/);
  assert.match(initialize, /key.Flush\(\);\s*Log\("AllowedWorkspaceDrives: default C,D written."\);/);
  assert.match(install, /}\s*try \{ SandboxRuntime.Install\(destination\); \}\s*catch \(Exception error\) \{ SandboxRuntime.Log\("setup_warning: sandbox-install; " \+ error.Message\); \}\s*SetupProgress.Phase\("done", 100, 100, 1\);\s*return shortcutSkipped;/);
  // An explicit installer choice replaces the policy; without one only a missing value is created.
  assert.match(initialize, /if \(chosen != null\)\s*\{\s*key.SetValue\("AllowedWorkspaceDrives", chosen, RegistryValueKind.String\);\s*key.Flush\(\);[^}]*return;\s*\}/);
  // The sandbox is removed only after the uninstall commits, using the moved tree's CLI before cleanup deletes it.
  assert.match(uninstall, /journal.Save\("committed"\); SetupCheckpoint.Hit\("uninstall-committed"\);\s*\/\/[^\n]*\n\s*SandboxRuntime.Uninstall\(record.Backup\);\s*try \{ Cleanup.Run\(record.Id\); \}/);
  assert.doesNotMatch(uninstall, /SandboxRuntime.Uninstall\(destination\)/);
  assert.match(runtime, /private const string ProductKey = @"SOFTWARE\\AiMoOutput";/);
  assert.match(runtime, /private const string Marker = "SandboxRuntimeInstalledByAiMo";/);
  assert.match(runtime, /RegistryHive.LocalMachine, RegistryView.Registry64/);
  assert.match(runtime, /if \(result.Value<bool>\("preexisting"\)\) return;/);
  assert.match(runtime, /key.SetValue\(Marker, 1, RegistryValueKind.DWord\);/);
  assert.match(runtime, /if \(key\?\.GetValue\(Marker, null, RegistryValueOptions.DoNotExpandEnvironmentNames\) == null\) return;/);
  assert.match(runtime, /finally\s*\{\s*key.DeleteValue\(Marker, false\);/);
  assert.match(runtime, /Run\(destination, "sandbox-install"\)/);
  assert.match(runtime, /Run\(destination, "sandbox-uninstall"\)/);
  assert.match(runtime, /Path.Combine\(destination, "lib", "connector", "runtime", "node.exe"\)/);
  assert.match(runtime, /Path.Combine\(destination, "lib", "connector", "app", "apps", "connector", "dist", "main.js"\)/);
  assert.match(runtime, /Program.Quote\(entry\) \+ " local-agent " \+ command/);
  for (const line of [
    'UseShellExecute = false,', 'CreateNoWindow = true,',
    'WindowStyle = ProcessWindowStyle.Hidden,',
    'RedirectStandardOutput = true,', 'RedirectStandardError = true,',
    'private const int TimeoutMilliseconds = 300000;',
    'if (process.ExitCode != 0) throw new IOException',
    'if (result["error"] != null || result["installed"]?.Type != JTokenType.Boolean ||',
    'result.Value<bool>("installed") != true || result["preexisting"]?.Type != JTokenType.Boolean)',
    'Log(command + ": stdout=" + stdout);', 'Log(command + ": stderr=" + stderr);',
  ]) assert.ok(runtime.includes(line), line);
  assert.doesNotMatch(runtime, /UseShellExecute\s*=\s*true|cmd\.exe|powershell|pwsh|File\.Write|Directory\.Create/i);
  assert.match(runtime, /process.WaitForExit\(Remaining\(timer\)\)/);
  assert.match(runtime, /Task.WaitAll\(new\[\] \{ output, errors \}, Remaining\(timer\)\)/);
}

test('Setup sandbox lifecycle is optional, after install commit, and before uninstall tree removal', () => {
  assertSandboxSetup(sandboxSetupSources());
});

test('sandbox layout guards reject removed safety lines and a pre-commit hook without disk mutations', () => {
  const original = sandboxSetupSources();
  const removals = {
    install: [
      'journal.Save("committed");',
      'try { SandboxRuntime.InitializeAllowedWorkspaceDrives(allowedDrives); }',
      'catch (Exception error) { SandboxRuntime.Log("setup_warning: allowed-workspace-drives; " + error.Message); }',
      'try { SandboxRuntime.Install(destination); }',
      'catch (Exception error) { SandboxRuntime.Log("setup_warning: sandbox-install; " + error.Message); }',
    ],
    uninstall: ['SandboxRuntime.Uninstall(record.Backup);'],
    runtime: [
      'if (key.GetValue("AllowedWorkspaceDrives", null, RegistryValueOptions.DoNotExpandEnvironmentNames) != null)',
      'key.SetValue("AllowedWorkspaceDrives", "C,D", RegistryValueKind.String);',
      'private const string Marker = "SandboxRuntimeInstalledByAiMo";',
      'if (result.Value<bool>("preexisting")) return;',
      'key.SetValue(Marker, 1, RegistryValueKind.DWord);',
      'if (key?.GetValue(Marker, null, RegistryValueOptions.DoNotExpandEnvironmentNames) == null) return;',
      'key.DeleteValue(Marker, false);',
      'UseShellExecute = false,',
      'CreateNoWindow = true,',
      'RedirectStandardOutput = true,',
      'RedirectStandardError = true,',
      'private const int TimeoutMilliseconds = 300000;',
      'if (process.ExitCode != 0) throw new IOException',
      'Log(command + ": stdout=" + stdout);',
      'Log(command + ": stderr=" + stderr);',
    ],
  };
  for (const [file, lines] of Object.entries(removals)) {
    for (const line of lines) {
      assert.ok(original[file].includes(line), line);
      assert.throws(() => assertSandboxSetup({ ...original, [file]: original[file].replace(line, '') }), assert.AssertionError, line);
    }
  }
  const moved = original.install.replace('try { SandboxRuntime.Install(destination); }', '')
    .replace('journal.Save("committed");', 'SandboxRuntime.Install(destination);\n                    journal.Save("committed");');
  assert.throws(() => assertSandboxSetup({ ...original, install: moved }));
  assert.throws(() => assertSandboxSetup({
    ...original, runtime: original.runtime.replace('UseShellExecute = false,', 'UseShellExecute = true,'),
  }));
});

test('elevated sandbox maintenance strips Node preload variables and kills the whole process tree', () => {
  const source = readFileSync(new URL('../AiMo.Setup/SandboxRuntime.cs', import.meta.url), 'utf8');
  assert.match(source, /StartsWith\("NODE_", StringComparison\.OrdinalIgnoreCase\)/);
  assert.match(source, /EnvironmentVariables\.Remove\(name\)/);
  assert.match(source, /taskkill\.exe"\), "\/PID " \+ id \+ " \/T \/F"\)/);
  assert.doesNotMatch(source, /process\.Kill\(\)/);
});

test('setup cleanup and journal limits fit the current product tree size', () => {
  const tree = readFileSync(new URL('../AiMo.Setup/CleanupTree.cs', import.meta.url), 'utf8');
  const inventory = readFileSync(new URL('../AiMo.Common/Installation/SetupCleanupInventory.cs', import.meta.url), 'utf8');
  const journal = readFileSync(new URL('../AiMo.Common/Installation/SetupJournal.cs', import.meta.url), 'utf8');
  const number = (source, pattern) => Number(pattern.exec(source)?.[1].replace(/_/g, '') ?? 0);
  // 2026.10.26.2 shipped 18752 entries; cleanup refused it at the old 10000 cap and blocked every later install.
  assert.ok(number(tree, /MaxEntries = (\d[\d_]*);/) >= 100000);
  assert.match(tree, /opened\.Count > MaxEntries/);
  assert.ok(number(inventory, /entries\.Count >= (\d[\d_]*)/) >= 100000);
  assert.match(journal, /MaxBytes = 32 \* 1024 \* 1024;/);
});

test('installer shows Setup progress, offers the drive page, and passes only explicit drive choices', () => {
  const nsi = readFileSync(join(root, 'deploy/workbench/windows/AiMoOutput.nsi'), 'utf8');
  const program = readFileSync(join(root, 'AiMo.Setup/Program.cs'), 'utf8');
  const transaction = readFileSync(join(root, 'AiMo.Setup/Transaction.cs'), 'utf8');
  assert.ok(nsi.indexOf('!insertmacro MUI_PAGE_DIRECTORY') < nsi.indexOf('Page custom DrivesPage DrivesPageLeave'));
  assert.ok(nsi.indexOf('Page custom DrivesPage DrivesPageLeave') < nsi.indexOf('!insertmacro MUI_PAGE_INSTFILES'));
  assert.match(nsi, /\$\{GetOptions\} \$0 "\/DRIVES=" \$1/);
  assert.match(nsi, /System::Call 'kernel32::GetDriveTypeW\(w r13\) i \.r0'\s*\$\{If\} \$0 = 3/);
  assert.match(nsi, /\$\{If\} \$R8 == ""\s*MessageBox MB_ICONEXCLAMATION "\$\(L_DrivesNone\)"\s*Abort/);
  // Setup runs hidden and is polled; no blocking exec, no PowerShell.
  assert.doesNotMatch(nsi, /nsExec::\w+ '"\$PLUGINSDIR\\AiMo\.Setup\.exe" install/);
  assert.match(nsi, /--progress "\$PLUGINSDIR\\progress\.txt" --output "\$PLUGINSDIR\\install-output\.txt"/);
  assert.match(nsi, /StrCmp \$DriveArg "" \+2\s*StrCpy \$2 '\$2 --allowed-drives "\$DriveArg"'\s*Call RunSetupWithProgress/);
  assert.match(nsi, /kernel32::CreateProcessW\(p 0, w r2, p 0, p 0, i 0, i 0x08000000,/);
  assert.match(nsi, /kernel32::WaitForSingleObject\(p r5, i 300\)/);
  assert.match(nsi, /StrCmp \$0 "258" progressLoop/);
  assert.match(nsi, /kernel32::GetExitCodeProcess\(p r5, \*i \.r0\)/);
  assert.match(nsi, /StrCpy \$0 \$SetupExit\s*StrCmp \$1 "" 0 \+2\s*StrCpy \$1 "AiMo.Setup exit code \$0"\s*FileWrite \$SetupLogHandle "Transaction exit=\$0/);
  assert.doesNotMatch(nsi, /powershell|pwsh/i);
  // An explicit empty /DRIVES= is refused, not treated as unspecified; the transcript is UTF-16LE.
  assert.match(nsi, /\$\{If\} \$1 == ""\s*MessageBox MB_ICONSTOP "\$\(L_DrivesNone\)" \/SD IDOK\s*SetErrorLevel 10\s*Abort/);
  assert.match(nsi, /FileReadUTF16LE \$6 \$R0/);
  assert.match(program, /new BestEffortWriter\(new StreamWriter\([\s\S]*new UnicodeEncoding\(false, false\)/);
  assert.ok(program.indexOf('Console.SetOut(output)') < program.indexOf('"Invalid allowed drives: "'), 'drive validation must follow transcript redirection');
  assert.match(program, /install = SetupInstallOptions.Parse\(args\);[\s\S]*args = install.Arguments;/);
  assert.match(program, /Transaction.Install\(args\[1\], args\[2\], args\[3\], args\[4\], install!.AllowedDrives == null \? null : SetupInstallOptions.NormalizeDrives\(install.AllowedDrives\)\)/);
  const phases = ['"verify", 0, 15', '"copy", 15, 45', '"protect", 45, 60', '"switch", 60, 70', '"audit", 70, 88', '"cleanup", 88, 94', '"sandbox", 94, 100', '"done", 100, 100'];
  let previous = -1;
  for (const phase of phases) {
    const at = transaction.indexOf('SetupProgress.Phase(' + phase);
    assert.ok(at > previous, phase);
    previous = at;
  }
  assert.ok(transaction.indexOf('SetupProgress.Phase("sandbox"') > transaction.indexOf('journal.Save("committed");'));
});

test('user shortcuts resolve the console user from SYSTEM and query explorer with its WMI key', () => {
  const shortcuts = readFileSync(join(root, 'AiMo.Setup/UserShortcuts.cs'), 'utf8');
  // Without Handle (the Win32_Process key) the objects have no path and GetOwnerSid throws InvalidOperationException.
  assert.match(shortcuts, /new ManagementObjectSearcher\("SELECT Handle, ProcessId, SessionId FROM Win32_Process WHERE Name = 'explorer\.exe'"\)/);
  // Managed (MSI/SYSTEM) installs run in session 0; the person at the console is in the active console session.
  assert.match(shortcuts, /if \(session == 0\) \{ uint console = WTSGetActiveConsoleSessionId\(\);/);
  const program = readFileSync(join(root, 'AiMo.Setup/Program.cs'), 'utf8');
  assert.match(program, /Console\.Error\.WriteLine\(error\.StackTrace\); return 1;/);
});
