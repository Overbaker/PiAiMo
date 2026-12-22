// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { LocalAgentConfig, refusal } from './config.js';
import { DockerSandbox, PI_VERSION, type SandboxBackend } from './sandbox.js';
import { defaultSandbox } from './broker.js';
import { AclCleanup, workspaceRootKey } from './srt-acl.js';
import { VENDORED_SRT_WIN_EXE, resolveSrtWin, checkWindowsSandboxStatusAsync, getWindowsProfileReadStatusAsync, installWindowsSandboxAsync, uninstallWindowsSandbox } from '@anthropic-ai/sandbox-runtime';
import { allowedLocalToolKinds } from '@aimo/contracts/executor';
const execute = promisify(execFile);
interface CliOptions {
  sandbox?: (config: LocalAgentConfig) => SandboxBackend;
  platform?: NodeJS.Platform;
  output?: (result: unknown) => void;
}
const srtWin = () => resolveSrtWin({ path: VENDORED_SRT_WIN_EXE });
// Run by the elevated installer: no Connector data directory is created, and kept grants of the
// owner (not the installing administrator) cannot be released from here.
async function installerMaintenance(verb: 'sandbox-install' | 'sandbox-uninstall'): Promise<unknown> {
  if (verb === 'sandbox-install') {
    const preexisting = (await checkWindowsSandboxStatusAsync({ srtWin: srtWin() })).user.provisioned;
    const installed = await installWindowsSandboxAsync({ skipProfileGrant: true, srtWin: srtWin() });
    if (installed.cancelled) refusal('sandbox_install_cancelled');
    return { installed: true, preexisting };
  }
  const result = uninstallWindowsSandbox({ srtWin: srtWin() });
  if (result.cancelled) refusal('sandbox_uninstall_cancelled');
  return { ...result, uninstalled: true };
}
/** Local owner entry only. Not exposed through the remote device command protocol. */
export async function localAgentCli(argv: string[], options: CliOptions = {}): Promise<void> {
  const [verb, ...args] = argv; const flags: Record<string, string> = {};
  const output = options.output ?? (value => process.stdout.write(JSON.stringify(value) + '\n'));
  const failure = (error: unknown) => { process.exitCode = 1; output({ error: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'sandbox_maintenance_failed' }); };
  const windowsOnly = () => { if ((options.platform ?? process.platform) !== 'win32') refusal('windows_sandbox_platform_required'); };
  if (verb === 'sandbox-install' || verb === 'sandbox-uninstall') {
    try { windowsOnly(); if (args.length) refusal('local_agent_argument_invalid'); output(await installerMaintenance(verb)); } catch (error) { failure(error); }
    return;
  }
  for (let i = 0; i < args.length; i += 2) { const key = args[i]; const value = args[i + 1]; if (!key?.startsWith('--') || !value || flags[key]) refusal('local_agent_argument_invalid'); flags[key] = value; }
  if (Object.keys(flags).some(key => !['--data-dir', '--path', '--label', '--read-only', '--id', '--image', '--command', '--args', '--workspaces', '--url', '--token-env'].includes(key))) refusal('local_agent_argument_invalid');
  const directory = resolve(flags['--data-dir'] ?? process.env.AIMO_CONNECTOR_DATA_DIR ?? join(homedir(), '.aimo', 'connector'));
  const config = new LocalAgentConfig(join(directory, 'local-agent'));
  const backend = () => (options.sandbox ?? defaultSandbox)(config);
  if (verb === 'sandbox-status') {
    try {
      windowsOnly(); const sandbox = backend();
      output({ status: await checkWindowsSandboxStatusAsync({ srtWin: srtWin() }), profileRead: await getWindowsProfileReadStatusAsync({ srtWin: srtWin() }), runtime: await sandbox.probe(sandbox.pin(config.read().runtime)), aclCleanupPending: new AclCleanup(config.directory).roots() });
    } catch (error) { failure(error); }
    return;
  }
  let result: unknown;
  switch (verb) {
    case 'grant': refusal('project_authorization_required');
    case 'revoke': {
      const id = flags['--id'] ?? ''; config.revoke(id);
      const snapshot = config.read(); const grant = snapshot.workspaces.find(workspace => workspace.id === id)!;
      // Only record: the Connector broker stops workers on that root before releasing its kept grant.
      const recorded = !!backend().releaseWorkspace && !snapshot.workspaces.some(workspace => workspace.enabled && workspaceRootKey(workspace.path) === workspaceRootKey(grant.path));
      if (recorded) new AclCleanup(config.directory).record(grant.path);
      result = { revoked: true, ...(recorded ? { cleanup: 'recorded' } : {}) }; break;
    }
    case 'mcp-add': {
      const argumentsValue: unknown = JSON.parse(flags['--args'] ?? '[]'); if (!Array.isArray(argumentsValue) || argumentsValue.some(v => typeof v !== 'string')) refusal('mcp_grant_invalid');
      const server = config.addMcp(flags['--label'] ?? '', flags['--command'] ?? '', argumentsValue, (flags['--workspaces'] ?? '').split(',').filter(Boolean)); result = { serverId: server.id, revision: server.revision }; break;
    }
    case 'mcp-add-http': {
      const token = flags['--token-env'] ? process.env[flags['--token-env']] : undefined;
      if (flags['--token-env'] && !token) refusal('mcp_auth_missing');
      const server = config.addHttpMcp(flags['--label'] ?? '', flags['--url'] ?? '', (flags['--workspaces'] ?? '').split(',').filter(Boolean), token);
      result = { serverId: server.id, revision: server.revision }; break;
    }
    case 'mcp-revoke': config.revokeMcp(flags['--id'] ?? ''); result = { revoked: true }; break;
    case 'runtime-activate': {
      if (!flags['--image'] || !/^[a-zA-Z0-9:/.@_-]+$/.test(flags['--image'])) refusal('runtime_image_invalid');
      const { stdout } = await execute('docker', ['image', 'inspect', flags['--image'], '--format', '{{.Id}}'], { timeout: 10_000, maxBuffer: 4096, windowsHide: true });
      const pin = { image: stdout.trim(), piVersion: PI_VERSION, protocolVersion: 2 as const, validatedAt: new Date().toISOString() };
      const state = await new DockerSandbox().probe(pin); if (!state.available) refusal(state.reason ?? 'sandbox_backend_unavailable');
      const { stdout: validation } = await execute('docker', ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000', '--memory', '1g', '--pids-limit', '128', '--tmpfs', '/tmp:rw,nosuid,nodev,size=67108864,mode=1777', pin.image, '--validate'], { timeout: 30_000, maxBuffer: 4096, windowsHide: true });
      const proof = JSON.parse(validation); if (proof.piVersion !== PI_VERSION || proof.protocolVersion !== 2 || proof.mode !== 'tool-executor' || proof.sandbox !== true) refusal('runtime_validation_failed');
      config.setRuntime(pin); result = state; break;
    }
    case 'runtime-rollback': {
      config.rollback(); const sandbox = backend(); const snapshot = config.read();
      result = await sandbox.probe(sandbox.pin(snapshot.runtime)); break;
    }
    case 'runtime-check-updates': {
      const response = await fetch('https://registry.npmjs.org/@earendil-works%2fpi-coding-agent/latest', { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) refusal('runtime_update_check_failed');
      const info = await response.json() as { version?: string }; result = { supported: PI_VERSION, latest: info.version, activation: 'Requires a compatible validated image; running jobs retain their image.' }; break;
    }
    case 'status': {
      // Maintenance runs under the OS owner; expose project IDs for MCP registration, never local paths.
      const snapshot = config.read();
      const workspaces = snapshot.workspaces.map(grant => ({ workspaceId: grant.id, label: grant.label, revision: grant.revision,
        readOnly: grant.readOnly, enabled: grant.enabled, binding: grant.binding ?? 'legacy',
        ...(grant.principalId ? { principalId: grant.principalId } : {}), ...(grant.projectId ? { projectId: grant.projectId } : {}), ...(grant.deviceId ? { deviceId: grant.deviceId } : {}) }));
      const sandbox = backend(); const runtime = await sandbox.probe(sandbox.pin(snapshot.runtime));
      result = { runtime, backend: runtime.sandbox, operations: runtime.operations ?? allowedLocalToolKinds(runtime, false), reason: runtime.reason ?? null, workspaces, servers: config.servers('local') }; break;
    }
    default: refusal('local_agent_command_invalid');
  }
  output(result);
}
