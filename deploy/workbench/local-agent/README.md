# Local tool executor under the cloud Durable

The cloud Durable owns the conversation, agent loop, model requests, checkpoints and tool selection. Connector is only an execution site for an explicit cloud tool call, identified by parent run, Durable task and Durable call. It never runs Pi Agent/RPC sessions or forwards model conversations. Registered MCP descriptors can be discovered by the cloud agent; calls stay at the registered site and credentials stay with their owner.

On Windows the Connector runs these tools in the bundled native sandbox (`@anthropic-ai/sandbox-runtime` 0.0.81, installed by AiMoOutput Setup; see openspec change `aimo-windows-local-tool-sandbox`), limited to folders on the drives in `HKLM\SOFTWARE\AiMoOutput\AllowedWorkspaceDrives` (default C,D). The optional Docker image uses official `@earendil-works/pi-coding-agent@1.5.0` read/write/edit/bash tool factories and official Pi MCP transport. Each container executes exactly one operation. No provider extension, prompt, local session or model callback exists. MCP sampling requests have no handler. Protocol 2 and `tool-executor` mode are mandatory; protocol 1 images fail closed.

The existing AiMoOutput Launcher and installation layout are unchanged. Owner settings and tool receipt journals remain outside the release directory. On Windows the native sandbox is used by default; Docker with a Linux-container backend is an optional alternative for coding-tool execution; selecting and authorizing a project folder works without it. No Docker/WSL auto-install or unrestricted subprocess fallback exists.

```sh
docker build -t aimo-local-pi:tool-executor-v2 deploy/workbench/local-agent
connector local-agent runtime-activate --image aimo-local-pi:tool-executor-v2
connector local-agent status
connector local-agent revoke --id <workspace-id>
connector local-agent runtime-check-updates
connector local-agent runtime-rollback
```

`connector` represents the installed Connector Node entry. All commands accept `--data-dir <existing-connector-data-directory>`. Runtime activation resolves immutable image identity and checks pinned package version, protocol, non-root execution, no network, readonly image and no-new-privileges. Running tools retain their image. A rollback to a protocol 1 image remains unavailable until a protocol 2 image is activated.

### Authorize folders from the project

Open the project's **Files** panel and choose **Add folder**. Select a computer when several are connected. Paste an optional absolute folder path to locate a candidate, or leave it empty to browse. Confirm the project, actual folder and read-only/read-write permission in the native window on that computer. Read-only is the initial choice. Launcher manages connection and updates; it has no project-folder configuration step.

The browser sends only a consent request; a path hint is not a grant. Plaintext hints are not retained in Cloud state, receipt lists or logs. Cloud and Connector reconcile one request identity after a lost response. Cancelling or changing projects cannot attach that request to another project. A grant becomes usable only after local consent and project binding. Pending or failed requests preserve the draft.

Each account/project/device grant has an independent opaque ID and revision. Reusing the same physical folder in another project requires another confirmation. Replacing the selected folder affects future submissions; **Revoke** separately blocks new effects and asks the device to stop dependent work. An offline device remains “awaiting confirmation”; the UI does not claim its process has already stopped. Folder access does not upload a directory, enable MCP or grant Rhino/GH document write access.

This flow requires the upgraded Connector and the compiled `lib/connector/AiMo.FolderAccess.exe` plus `folder-access.identity.json` in the existing AiMoOutput package. The helper uses inherited private pipes, checks parent owner/session and is not a second daily entry point. Old Connectors retain ordinary features but cannot create project folder grants. Old global grants are not silently copied into projects; confirm them from the project UI. The maintenance CLI `grant` verb refuses with `project_authorization_required`; status and revoke remain owner-local maintenance operations.

### Register from an installed Windows Connector

Use the same Windows user and data directory as the Launcher. The installed Connector must contain the protocol 2 local tool executor; a Cloud/Web upgrade does not upgrade the Windows installation. In PowerShell, resolve the existing installation without assuming a drive:

```powershell
$aimoInstall = (Get-ItemProperty 'HKLM:\Software\AiMoOutput').InstallDir
$connectorNode = Join-Path $aimoInstall 'lib\connector\runtime\node.exe'
$connectorEntry = Join-Path $aimoInstall 'lib\connector\app\apps\connector\dist\main.js'
& $connectorNode $connectorEntry local-agent status
```

Authorize the directory from the project Files panel first. Local status lists project-scoped workspace metadata for the owner. If coding tools are needed, activate the validated image separately; register MCP only against the explicitly chosen project grant ID:

```powershell
& $connectorNode $connectorEntry local-agent runtime-activate --image aimo-local-pi:tool-executor-v2
& $connectorNode $connectorEntry local-agent mcp-add-http --label localtools --url http://127.0.0.1:3000/mcp --workspaces <project-workspace-id>
& $connectorNode $connectorEntry local-agent status
```

The example HTTP endpoint must already be running and speak MCP. Add `--token-env MY_MCP_TOKEN` if it needs a bearer token, supplying the value through that user's environment; do not put the token in command arguments. Configuration is saved in `<connector-data-dir>/local-agent/config.json`, protected for the owner. Do not copy it into the installation or cloud. Reusing a label updates the registration revision; use `mcp-revoke --id <server-id>` to disable it. Existing runs retain their frozen registration and reject changed revisions; start a new task after changing registration.

In AIMO Web, use the project Files panel to select its authorized folder and any registered MCP, then submit the task. No cloud/local execution-environment selector is required. The cloud sees public descriptors and calls the Connector over its existing outbound connection; no inbound public port is needed for the loopback example. Registration is currently a local maintenance CLI action, not a Launcher graphical form. A readonly grant supports discovery but rejects `mcp_call`, including tools that claim to be read-only.

For stdio, use `mcp-add` below. The script and dependencies must already be available inside the image or selected folder (`/workspace` in the container); network-disabled execution cannot download packages on demand. An HTTP server runs outside that container: the grant controls which AIMO tasks may call it, but its own process permissions and filesystem access must be restricted by the server operator.

The local owner registers MCP per granted workspace:

```sh
connector local-agent mcp-add --label files --command node --args '["/workspace/tools/mcp.mjs"]' --workspaces <workspace-id>
connector local-agent mcp-add-http --label docs --url https://service.example/mcp --workspaces <workspace-id> --token-env MY_MCP_TOKEN
connector local-agent mcp-revoke --id <server-id>
```

Stdio servers run inside the network-disabled tool container. HTTP servers use the outer endpoint-specific broker; protected credentials never enter the container or cloud descriptors. HTTP is accepted only for loopback development; remote endpoints require HTTPS. Discovery is bounded and does not invoke tools. Cloud registrations execute in the cloud, not by forwarding cloud secrets into a local process.

The container mounts only the selected workspace and no Docker socket, owner Pi home, host credentials or Connector state. It has a readonly root, bounded CPU/memory/processes and an ephemeral `/tmp`. Readonly execution admits only `read` and `mcp_list`. Host workspace permissions must permit UID 1000; Connector does not change them. The image includes Node, bash, Python, git and ripgrep; it does not load project agent extensions or skills automatically.

Up to four tools execute concurrently across workspace grants; readonly tools may share a workspace, while a writer excludes other tools on that workspace. Each cloud-selected operation gets a durable receipt before dispatch. Repeated identical execution identities query the receipt, never rerun the tool. Changed operation/scope with the same identity is rejected. Disconnect does not transfer the agent loop; the cloud resumes from tool receipts. Process loss or cancellation after dispatch produces `unknown`, because partial effects cannot be disproved. Revoke stops active tools and refuses further dispatch.

Tool results return to the cloud call as structured data. Optional files under `aimo-outputs/<job-hash>/` return device-only hashes/paths until explicitly uploaded. Tool success is not design verification.

```sh
AIMO_LOCAL_PI_TEST_IMAGE=aimo-local-pi:tool-executor-v2 node --import tsx --test apps/connector/test/local-agent*.test.ts
```

The real-container smoke exercises official read/write/edit/bash and stdio MCP with no LLM callback or credentials. Windows Docker and Rhino/GH acceptance remain separate real-machine checks.

### Rollout and rollback

Deploy Cloud support first, then ship Connector/helper in the same AiMoOutput Windows package, then enable the project entry for capable devices. Preserve the system-resolved or registered installation root and owner-private state. A compatible Connector advertises protocol support even when the helper is missing: new prompts are unavailable, but request status, cancellation and revocation still work.

Disable new requests to pause rollout; retain receipt queries and revocation. Never downgrade configuration to a reader that drops principal/project binding. Accepted legacy jobs remain bounded to their frozen identity for completion/cancellation/reconciliation, but legacy grants cannot admit new jobs. Receipts and grants stay outside the release tree. A failed commit acknowledgement or lost project access triggers durable cleanup independent of the original user's browser session.
