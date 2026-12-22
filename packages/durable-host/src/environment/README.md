# Conversation execution environment

`createConversationEnvironment(options, runner)` implements Pi Durable 1.5.0's
`ExecutionEnv`. `conversationId` is the AiMo conversation's string identifier;
Pi's internal `EnvTarget.conversationId` is a numeric ID, so L0 must resolve that
ID to the admitted AiMo conversation before constructing these options. Each
call may get a fresh environment facade; its ID and writable mounts remain
stable. The caller supplies authorized project, skill bundle and snapshot
directories. Only the exact bundle and snapshot version is visible.

The implementation lives here to keep Durable harness types out of cloud's Pi
runtime. The module entry is `src/environment/index.ts`; existing package exports,
cloud modules and dependency manifests are unchanged in task 2.6.

`ConversationContainerRunner.open(spec)` owns container lifecycle. It must reuse
one container keyed by `spec.id`, bind each listed mount with its `readOnly` flag,
and return a `ContainerSession` whose filesystem, resolver, watchers and shell
operate exclusively in that namespace. `resolvePath` must confine symlinks and
return both the backend path and its canonical virtual path, including paths
whose final file does not exist yet. `withFileOperation` keeps resolution and
use together. The facade checks canonical targets before every mutation;
mount roots cannot be removed or renamed. Cleanup shuts down this facade's
commands/watchers and removes its temporary files, preserving conversation data.

`LocalDirectoryRunner` is a Linux test runner using real temporary directories
and the already installed `/usr/bin/bwrap`. Shells use an empty, read-only root,
the same four data binds, read-only system binaries/libraries, and `/dev/null`.
No host home, environment, `/etc`, `/tmp`, `/proc`, network or artifacts directory
is exposed. Writable filesystem operations and shells share a runner-wide gate
to prevent a shell from swapping a symlink during a host-side file operation.
Polling watches re-resolve targets inside that gate and skip nested symlinks.
Fixture directories must be owned exclusively by the runner's caller; this
backend is for tests, not an alternative production sandbox. Missing Bubblewrap
or namespace support fails closed. No Docker daemon or provider is required.

## Docker wiring

`DockerConversationRunner` uses a `DockerConversationPort` supplied by cloud's
`configuredDurableRunner`. The adapter reuses `DockerProjectSandbox` with a
conversation namespace and the complete mount table, preserving its configured
network, unprivileged user, capability restrictions, CPU/memory/PID limits,
project quota checks and process-tree cancellation. Startup checks Docker's image
and protected network before opening Durable storage. No local runner is selected
unless the caller supplies the explicit fixture option.

Filesystem requests execute the installed Pi `NodeExecutionEnv` inside the
container, including persistent readers and watchers. Only its dependency-free
filesystem module directory is mounted read-only under `/aimo/runtime/env`; cloud
and provider code are absent. A conversation shares one file service across
facades; it exits after thirty seconds without requests, readers or watchers.
Shells use an explicit environment, retain complete spilled output in `/scratch`,
and run through the sandbox's existing cancellation wrapper. Facade cleanup closes
its readers/watchers and removes its temporary files before disconnecting.

Cloud never imports Pi Durable directly. The production runner, file protocol
and Pi environment types remain behind `@aimo/durable-host` exports. Package tests
exercise the transport in bounded namespaces; deployment-specific Docker image,
firewall and real-device acceptance remain operator checks.

Run `npm run typecheck -w @aimo/durable-host` and
`npm run test -w @aimo/durable-host`. `test/host-environment.test.ts` registers all
24 installed Pi environment conformance cases and exercises Pi's actual coding
tools through a MemoryStorage Harness using only the faux provider.
