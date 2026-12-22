# Windows Connector platform acceptance

This bounded suite validates the Windows implementations of Node SQLite persistence,
current-owner file access rules, process exclusion, junction confinement, and invalid
CLI arguments. It also reuses the engine and device-session tests with explicit fake
execution adapters. It does not pair a device, open a cloud connection, connect to a
Router pipe, use the lab call bridge, or operate Rhino/Grasshopper.

The runtime must be Windows Node >= 22.19. The observed Node version and architecture
are printed into the TAP output. A successful platform run does not establish a real
cloud/model/Connector/Router journey, the interactive Router owner's pipe access,
production startup, or P0 acceptance.

## Build the exact test package

From the repository root, after the contracts package has been built:

```sh
bash scripts/verify-workbench.sh node tests/windows/build-connector-platform.mjs
```

The builder uses the installed locked esbuild dependency and writes a unique package
under `.aimo-build/windows-connector-round3/`. `PACKAGE.json` identifies its run ID,
archive SHA-256, and package directory. `SOURCE-HASHES.json` records the exact bytes
esbuild consumed and the copied runner sources; a final comparison rejects concurrent
source edits. `SHA256SUMS` covers the transferred files. Local checks only parse the
generated JavaScript; they do not execute or substitute for Windows acceptance.

The bundle is a library imported by a separate driver. Running the library itself can
activate the bundled reference client's CLI guard, so always run `driver.test.mjs`.
The transport guard rejects TCP/TLS/HTTP/fetch and named-pipe connections, including
in the test runner's child processes. Fake callback transports remain usable.

## Run on an authorized Windows machine

Use an existing authenticated connection. Create exactly one task directory named
`aimo-connector-platform-<RUN-ID>`, verify the archive SHA-256, then extract the package
there. No package installation, service registration, scheduled task, account change,
or machine-level execution-policy change is required.

From a bounded foreground PowerShell invocation, run the extracted script:

```powershell
& 'D:\<approved-task-parent>\aimo-connector-platform-<RUN-ID>\run-platform.ps1' -TimeoutSeconds 180
```

The runner validates the directory identity and every package hash, refuses an existing
`results` or `fixtures` directory, redirects process-local TEMP/TMP into this run's
fixtures, and limits Node to 192 MiB heap, one test file at a time, and a 150 second test
timeout. The outer supervisor waits at most 180 seconds and records a concrete child
PID/start time. Keep the authenticated foreground invocation bounded as well; an SSH
disconnect can terminate a detached Session 0 child before it records a result.

The script changes ACLs only on its own test fixtures. It never calls `main(['run'])`
or `main(['pair'])`: even an explicit data directory would still acquire the real
user's default owner lock. Invalid command/flag tests stop before that branch.

## Evidence and cleanup

Preserve `results/stdout.tap`, `stderr.txt`, `running.json`, `result.json`, and each
`network.<pid>.json`. Verify all lengths/hashes in `result.json` after transfer. Test
failures remain failures; the two identity-mismatch paths deliberately expose Windows
SQLite handle leaks that POSIX unlink behavior can hide.

After the exact test process exits, the supervisor removes only the fixture directory
whose `.platform-owned` marker matches this run. It retains the package and results.
On timeout it does not kill an unknown process or clean open files: inspect the exact
recorded process identity before further action. Never clean another invocation's
directory, production Connector storage, or a retained P0 lease.
