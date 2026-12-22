# Windows product layout

2026-09-10 installer EXE distribution: `scripts/package-windows-installer.mjs` accepts the complete validated payload, but excludes `lib/connector/runtime/node.exe` from its embedded files. Setup restores those exact pinned bytes from an existing product installation or the official Node.js download before validating the complete manifest. Missing x64 .NET Desktop Runtime is downloaded from Microsoft and installed after hash/signature validation. Neither runtime binary is bundled in the EXE; final installed layout, licenses and complete portable ZIP behavior are unchanged. No global Node/npm installation or PATH changes are required. Windows acceptance of this new bootstrap path remains pending (OpenSpec I.7/I.8).

2026-09-14, **landed in `0b3a015`** (ownership migration `34c5c57`): OpenSpec U.2a replaces every PowerShell install / dependency / deployment / uninstall-preflight call with a **compiled net48 `AiMo.Setup.exe`**, with NSIS checking the system .NET Framework 4.8 release key before calling it and reporting that prerequisite explicitly if missing (`deploy/workbench/windows/AiMoOutput.nsi:44-50`); the calls are `preflight`, `node`, `install`, `user-shortcuts` and `uninstall` (`:71,94,110,133,153`). Source, hash and Microsoft-signature validation of the downloaded runtimes are unchanged. Do not reintroduce a `.ps1` step or ask users to relax ExecutionPolicy.

User decision, 2026-09-06: Windows publication continues to use **AiMoOutput** as the product directory and archive basename. Connector is part of that installation, not a separate AiMoConnector product directory. Cloud service releases remain independent.

**Install root baseline.** A new install defaults to the system-resolved 64-bit Program Files root, `$PROGRAMFILES64\AiMoOutput` (`deploy/workbench/windows/AiMoOutput.nsi:21`); the installer does not hardcode `C:` and does not put the product tree in `ProgramData`. An already registered root is read back from `HKLM\Software\AiMoOutput\InstallDir` (`:22,51`) and kept in place — **`windows-test-host`'s `D:\AiMoOutput` is upgraded where it is, not migrated**, so no second installation or duplicate device binding appears. The Launcher only checks for signed updates and opens the release page (`AiMo.Launcher/UpdateCheck.cs`), keeping no installer cache until the protected handoff (U.10/U.12) lands; pairing credentials and journals stay in the owner's `%USERPROFILE%\.aimo` regardless of which account runs the installer. **Landed in `0b3a015`:** a `ProgramData`-backed machine-level installer/recovery journal (`AiMo.Setup/JournalStorage.cs:12`), and treating the public Start Menu shortcut as a non-critical item that is skipped (changing no system ACL, recorded as `PublicShortcutSkipped`, `AiMo.Common/Installation/SetupJournal.cs:43`) when the public location is unsafe, pointing the user at `$INSTDIR\AiMo.Launcher.exe` instead.

Follow-up user decision: the final everyday entry is `AiMo.Launcher.exe`, with Connector login, connection and process supervision integrated into its UI. The cmd entries below describe the deployed transition and maintenance path. Launcher integration and a package that needs no manual Node/npm setup are pending OpenSpec tasks 8.1–8.7; they are not implemented by this directory relocation.

```text
AiMoOutput/
  AiMo.Launcher.exe
  Login-AiMo.cmd
  Start-AiMo.cmd
  lib/
    AiMo.Router.exe
    AiMo.Editor.exe
    connector/
      releases/<release-id>/
        package.json
        package-lock.json
        apps/connector/dist/
        packages/contracts/dist/
        node_modules/
  net48/  # existing Rhino 7 / Grasshopper filenames
  net8/   # existing Rhino 8 / Grasshopper filenames
```

Root login/start entries select the installed Connector release by a path relative to the entry file. Keep their names stable across updates. Within `setlocal`, put `%SystemRoot%\System32` and the Windows PowerShell directory ahead of inherited PATH entries: a Git Bash parent can otherwise select GNU `whoami.exe`, which rejects Windows `/user` arguments. Do not change the machine or user PATH globally.

On `windows-test-host`, the root is `D:\AiMoOutput`. Connector credentials, owner lock, journal and workspace remain in the original owner's `%USERPROFILE%\.aimo` storage. Relocating program files must not re-pair the device or copy/delete this state. Only one Connector may run for the owner.

For this first relocation, the online process may finish running from its original `D:\AiMoConnector` release. Prepare and verify the new release and root entries without interrupting it. Keep the old program files while that process uses them; make the old root entry scripts forward to `D:\AiMoOutput` so future launches use the canonical root. This compatibility directory is not a second deployment target.

Extract the hash-verified source archive to a new release directory and run the locked Connector/contracts production dependency install there. Do not copy `node_modules` workspace junctions from the old root: they may still resolve into the old release. Verify every `SHA256SUMS` entry, module loading and workspace link targets after installation.

`scripts/package-workbench.mjs` currently creates an internal Node component staging archive, not a complete Windows product distribution. A user-facing Windows archive must retain the `AiMoOutput` basename and contain the existing .NET layout plus Connector at the locations above. A Connector-only additive update must be identified as partial; never represent it as a complete replacement payload.

A partial update must also leave the root `SHA256SUMS` describing the exact complete installed tree. Before changing it, verify every unchanged file against the original root manifest and every replaced/new component file against the trusted component artifact, then atomically publish the merged manifest with the existing protected ACL and retain the old manifest plus component provenance outside the installation. An external component manifest alone does not satisfy this requirement: the next full installer validates the old root before creating its transaction and will correctly reject an unlisted or changed helper. Never regenerate a manifest by trusting arbitrary current disk bytes or weaken the installer validation to accept the mismatch.

The unified candidate packager is `node scripts/package-windows-workbench.mjs <clean-Windows-output> <verified-Node-runtime-directory>`. It emits `AiMoOutput.zip` with the existing .NET files, Connector under `lib/connector/app`, fixed Node under `lib/connector/runtime`, and `lib/connector/launcher.json`. Versioned `releases/<id>` remains the layout of the earlier script-based installation; the manifest selects the path used by the unified Launcher. The packager rejects private state, ELF and non-portable links.

The unified package retains `Start-AiMo.cmd` and `Login-AiMo.cmd` as compatibility filenames. Both open the adjacent `AiMo.Launcher.exe`, whose window handles login and connection. Their templates are in `deploy/workbench/windows`; the earlier Node-component scripts remain separate transitional templates. No global Node/npm installation or separate Connector process is started by these compatibility entries.

For the authorized full-product upgrade, first verify quiescent product processes and the complete new manifest. Resolve the existing root from `HKLM\Software\AiMoOutput\InstallDir` and move that whole registered installation tree to the recorded deployment backup without following or deleting its links, install the verified full candidate back at the original root, and reverify every file there before launching the existing scheduled task. Rollback restores that whole backup to the same root; original absolute workspace junctions then retain their original targets. Owner profile credentials and journal stay in place through both directions. This full-product replacement is distinct from the earlier additive Connector relocation below.

`scripts/build-windows-payload.sh` cleans its local `AiMoOutput` build directory. Assemble Connector after that .NET build; never run this cleanup against a live installation. Do not delete/recreate the registered AiMoOutput root to deploy Connector, overwrite existing .NET files, or add credentials to an archive. Complete combined Windows packaging/rollback acceptance remains tracked in OpenSpec task 6.5.


### Project folder confirmation helper

Project folder authorization adds compiled `lib/connector/AiMo.FolderAccess.exe` and its `folder-access.identity.json` to the existing AiMoOutput package. The Windows packager builds it from the reviewed checkout and records its SHA256; Connector accepts only the fixed package-relative helper with a matching identity. It runs in the same owner's interactive session through private inherited pipes, creates no additional shortcut or product root, and introduces no PowerShell installation step. Project selection starts in Web; Launcher remains the everyday connection entry. Consent receipts and project grants remain in the owner's Connector data directory outside the release tree.
