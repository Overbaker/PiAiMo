# Compiled Windows setup helper

`AiMo.Setup` is an x64 .NET Framework 4.8 console helper embedded by NSIS. It is not
the everyday Launcher, an installed service, a generic elevated command runner,
or a .NET 8 application. NSIS checks the system Framework release before invoking it.

Build from the repository root:

```sh
dotnet build AiMo.Setup/AiMo.Setup.csproj -c Release
```

The output is `.aimo-build/setup/net48`. NSIS embeds the EXE, its configuration,
AiMo.Common and Newtonsoft.Json together. Runtime pins are embedded resources;
there is no download-URL or signature-bypass command-line override.

Operations used by NSIS:

- `preflight`: attempt evidence-checked recovery of a single interrupted transaction, check process
  occupancy, detect Desktop Runtime, acquire/verify/install it if missing.
- `node PAYLOAD EXISTING`: reuse matching product Node or download the embedded official pin.
- `install PAYLOAD DESTINATION UNINSTALLER VERSION`: validate the complete tree, prepare ACL/unblock,
  move directories, register plugins/uninstaller/shortcut, and use the persisted recovery executor on exceptions.
- `check`: refuse uninstall while product/host/prerequisite processes are active.
- `cleanup ID`: retry cleanup of a committed transaction using its protected original inventory;
  never accept a caller-supplied deletion root. A terminal retry does not touch files.
- `uninstall DESTINATION`: one locked, journaled removal transaction. Move the verified old tree
  aside, conditionally remove only owned registration/shortcut values, commit, then clean up.
  Unknown values and personal state are preserved. Missing files with live registration are an
  explicit recovery error, not a successful uninstall. There is no separate unjournaled shortcut-delete command.

`install` returns 20 for core success with the public shortcut skipped, or 0 for ordinary success.
NSIS handles 20 as successful installation with an explicit warning and Launcher path; its process
exit remains 0. Skipping is decided before mutation and persisted as `PublicShortcutSkipped`;
it never creates a shortcut intent or changes system ACLs. Errors after a shortcut operation starts
still follow transaction recovery. The finish page always gives the direct ordinary-user launch path.

`user-shortcuts DESTINATION` runs after the install transaction commits. It adds `AiMo.lnk` to the Desktop and
the Start Menu Programs folder of the **signed-in** user, and it is never fatal.
- **Returns:** 0 when both shortcuts are in place, and 21 when one was skipped.
- **Target user:** the owner SID of `explorer.exe` in Setup's own session. Under over-the-shoulder UAC the
  elevated token is an administrator's, so `$DESKTOP`, HKCU and the process environment would point at the
  wrong profile.
- **Folder lookup:** the folders come from `HKU\<SID>\...\User Shell Folders`. `%USERPROFILE%` is expanded
  from that SID's `ProfileList` entry.
- **Why shortcuts must not elevate:** the Router's pipe is ACL'd to the account that starts it. The shortcut
  must therefore start the Launcher as that user. The `.lnk` is rejected if it carries the run-as-administrator
  flag, and Setup never launches AiMo.
- **Safe elevated write into user-controlled folders:**
  - no reparse point anywhere in the path;
  - the folder must be writable only by that user, SYSTEM, Administrators or TrustedInstaller;
  - bytes go to a `CreateNew` temporary, then an existing name is deleted and the file is moved in, with no
    overwrite and no write through a link;
  - an existing `AiMo.lnk` is replaced only when it is byte-identical to one Setup recorded, otherwise it is
    preserved;
  - the file's owner becomes the user, and its DACL stays inherited;
  - no folder DACL is ever changed.
- **Record:** entries are kept in the administrator-only `ProgramData\AiMo\Installer\user-shortcuts.json`.
  After a committed `uninstall`, only shortcuts still byte-identical to the record are deleted.

Read-only diagnostics: `probe` reports the actual x64 Desktop Runtime presence;
`audit DESTINATION` validates an installed manifest and administrator-owned/read-execute ACLs.
`pending` lists persisted transaction identities/stages without accepting recovery paths or executing repairs.
`recover ID` attempts pre-commit recovery using only journal-derived paths; committed transactions
are refused. Unknown tree/metadata contents are conflicts, not permission to overwrite them.
`verify-microsoft FILE` is the bounded child used for WinVerifyTrust on the pinned prerequisite.
All commands except `probe` require an already elevated token; the helper does not request UAC itself.

No installation operation invokes PowerShell or changes ExecutionPolicy. Logs include fixed stages,
vendor exit codes and the Microsoft log location. The vendor installer is not terminated on timeout;
its protected scratch is retained and subsequent occupancy checks refuse a still-running prerequisite.

Install operations now persist versioned intents/preimages under the system ProgramData
`AiMo/Installer/transactions` directory. Files are created with administrator/SYSTEM-only ACLs,
flushed, atomically replaced, and validated for schema, identity, size and checksum. A checksum is
corruption detection, not a replacement for the ACL trust boundary. Pending/corrupt records block
new mutable setup operations. Successful upgrades now attempt cleanup immediately after commit.
Cleanup persists `cleanup-pending` before deletion and `done` only after completion; a failure
retains the committed new version and reports the remaining material. Preflight and direct install
retry pending cleanup before a further installation; unresolved cleanup blocks the next install,
not use of the already committed version.

Recovery limits remain explicit. Following user approval of non-critical public shortcuts,
2026-09-14 Sandbox fixtures passed install/upgrade with a recorded skip, committed rollback refusal,
registry-conflict preservation, separate-process/repeated recovery, and preservation of a skipped
shortcut during recovery and the removal helper. These tiny fixture tests are not full EXE/UI,
safe-shortcut creation, complete uninstall, process-kill, or power-loss acceptance.
Recovery retains uncommitted staging/failed trees. Cleanup handles only a committed transaction's
recorded backup, pins ancestor and entry handles, rejects links/hardlinks/unsafe writers, hashes
the opened files and deletes through those same handles. Directories are removed only when empty;
unexpected staging/failed objects are conflicts. Windows fixture tests cover real nested deletion,
sharing conflicts, unknown files, partial retry and terminal idempotency. Actual crash/power-loss
testing and full-scale release acceptance remain outstanding.
NSIS now delegates all live uninstall mutations to one helper invocation. Journal Operation binds
install versus uninstall; an uninstall has an old tree and no new active tree. Pre-commit removal
can restore its recorded preimages; committed removal only continues cleanup. Race-hardened update
trust handoff, full fault coverage and release acceptance remain outstanding.
Do not represent this helper as the completed automatic updater. Sandbox fixtures and unreleased
test candidates do not replace signed release or power-loss acceptance.

## Process-termination tests (never distribute)

`-p:SetupFaultTest=true` appends a test-only compilation symbol and selects a separate
`setup-fault` output. Do not globally override `DefineConstants`: doing so can erase
the Framework symbols in referenced projects. An explicit global `OutputPath` puts
the helper directly in that path, without the usual appended framework folder.

The test build is marked `AIMO_SETUP_FAULT_INJECTION_BUILD`; the installer packager
rejects that marker in helper binaries. Ordinary builds omit checkpoint call sites
and injection logic. Test checkpoints accept only the WDAGUtilityAccount Sandbox
fixture under `C:\AiMoInput\faulthelper`, a fixed point and a validated random token;
they atomically publish a readiness marker and wait at most 60 seconds for the test
controller to terminate its own child. There is no production fault command.

`tests/windows/SetupCrashProbe.cs` is a standalone net48 adapter. The child invokes
the actual test-built installation transaction under the global mutex; after killing
it, the controller uses the ordinary helper for recovery/cleanup. The 2026-09-15
matrix now includes 25 upgrade, 3 fresh-install and 18 uninstall cuts, plus concurrent uninstall
refusal, normal/repeated uninstall and preservation of synthetic private user state. It uses tiny fixture payloads
without requiring Desktop Runtime or real Rhino, so it is not complete EXE, Rhino
registration, safe-shortcut, VM power-loss, or full fault-matrix acceptance.
