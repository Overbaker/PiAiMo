// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import type { LocalAgentRuntime, LocalAgentStart } from '@aimo/contracts/executor';
import { localServerId } from './config.js';
import type { McpGrant, RuntimePin, WorkspaceGrant } from './config.js';
import { RPC_FRAME_LIMIT } from './limits.js';
export { RPC_FRAME_LIMIT } from './limits.js';
const execute = promisify(execFile);
export const PI_VERSION = '1.5.0';
export interface WorkerProcess { timing?: { supervisorLoadedMs?: number; loadedReadyMs?: number }; send(frame: Record<string, unknown>): void; stop(): Promise<boolean>; exited: Promise<number | null> }
export interface SandboxBackend {
  pin(configured?: RuntimePin): RuntimePin | undefined;
  probe(pin?: RuntimePin): Promise<LocalAgentRuntime>;
  start(input: { pin: RuntimePin; workspace: WorkspaceGrant; start: LocalAgentStart; container: string; servers: McpGrant[] }, onFrame: (frame: Record<string, unknown>) => void): WorkerProcess;
  stopContainer(name: string): Promise<boolean>;
  releaseWorkspace?(path: string): Promise<'released' | 'pending' | 'failed'>;
}
export function sandboxArguments(image: string, container: string, workspace: WorkspaceGrant, readOnly: boolean): string[] {
  if (!/^sha256:[a-f0-9]{64}$/.test(image) || !/^aimo-pi-[a-f0-9]{32}$/.test(container)) throw new Error('runtime_identity_invalid');
  return ['run', '--rm', '--interactive', '--name', container, '--label', 'org.aimo.local-agent=1', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '128', '--memory', '1g', '--cpus', '2', '--user', '1000:1000', '--tmpfs', '/tmp:rw,nosuid,nodev,size=268435456,mode=1777', '--mount', `type=bind,src=${workspace.path},dst=/workspace${readOnly ? ',readonly' : ''}`, '--workdir', '/workspace', image];
}
export function dockerOperations(binaries: string): NonNullable<LocalAgentRuntime['operations']> {
  const present = new Set(binaries.trim().split(/\s+/));
  return ['read', 'ls', ...(present.has('rg') ? ['grep' as const] : []), ...(present.has('fd') ? ['find' as const] : []), 'write', 'edit', 'bash', 'mcp_list', 'mcp_call'];
}
export class DockerSandbox implements SandboxBackend {
  pin(configured?: RuntimePin): RuntimePin | undefined { return configured; }
  async probe(pin?: RuntimePin): Promise<LocalAgentRuntime> {
    const base: LocalAgentRuntime = { available: false, sandbox: 'docker', protocolVersion: 2, mode: 'tool-executor', ...(pin ? { piVersion: pin.piVersion, imageDigest: pin.image } : {}) };
    if (!pin) return { ...base, reason: 'runtime_not_configured' };
    if (pin.piVersion !== PI_VERSION || pin.protocolVersion !== 2 || !/^sha256:[a-f0-9]{64}$/.test(pin.image)) return { ...base, reason: 'runtime_version_unsupported' };
    try {
      const { stdout: platform } = await execute('docker', ['info', '--format', '{{.OSType}}'], { timeout: 10_000, maxBuffer: 4096, windowsHide: true });
      if (platform.trim() !== 'linux') return { ...base, reason: 'linux_container_backend_required' };
      const { stdout } = await execute('docker', ['image', 'inspect', pin.image, '--format', '{{json .Config.Labels}}'], { timeout: 10_000, maxBuffer: 8192, windowsHide: true });
      const labels = JSON.parse(stdout);
      if (labels?.['org.aimo.pi.version'] !== pin.piVersion || labels?.['org.aimo.pi.protocol'] !== '2' || labels?.['org.aimo.pi.mode'] !== 'tool-executor') return { ...base, reason: 'runtime_manifest_mismatch' };
      // Probe the immutable image, not the host PATH or an unverified capability label.
      const { stdout: binaries } = await execute('docker', ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '32', '--memory', '128m', '--cpus', '1', '--user', '1000:1000', '--entrypoint', '/bin/sh', pin.image, '-c', 'for tool in rg fd; do if "$tool" --version >/dev/null 2>&1; then echo "$tool"; fi; done'], { timeout: 15_000, maxBuffer: 4096, windowsHide: true });
      return { ...base, available: true, operations: dockerOperations(binaries) };
    } catch { return { ...base, reason: 'sandbox_backend_unavailable' }; }
  }
  async stopContainer(name: string): Promise<boolean> {
    try { await execute('docker', ['rm', '--force', name], { timeout: 15_000, maxBuffer: 4096, windowsHide: true }); return true; }
    catch {
      try { const { stdout } = await execute('docker', ['container', 'ls', '-a', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'], { timeout: 5000, maxBuffer: 4096, windowsHide: true }); return !stdout.trim(); } catch { return false; }
    }
  }
  start(input: { pin: RuntimePin; workspace: WorkspaceGrant; start: LocalAgentStart; container: string; servers: McpGrant[] }, onFrame: (frame: Record<string, unknown>) => void): WorkerProcess {
    const child: ChildProcessWithoutNullStreams = spawn('docker', sandboxArguments(input.pin.image, input.container, input.workspace, input.start.scope.readOnly), { stdio: 'pipe', windowsHide: true });
    let buffer = ''; let stopped = false;
    const stop = async () => { stopped = true; const removed = await this.stopContainer(input.container); if (removed) child.kill(); return removed; };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > RPC_FRAME_LIMIT) { void stop(); return; }
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        try { const value: unknown = JSON.parse(line); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); onFrame(value as Record<string, unknown>); }
        catch { void stop(); return; }
      }
    });
    // stderr may contain project content or provider diagnostics; never publish it as a system error.
    child.stderr.resume(); child.stdin.on('error', () => undefined);
    const exited = new Promise<number | null>(resolve => { child.once('error', () => resolve(null)); child.once('exit', code => resolve(code)); });
    const send = (frame: Record<string, unknown>) => { const text = JSON.stringify(frame) + '\n'; if (stopped || Buffer.byteLength(text) > RPC_FRAME_LIMIT || child.stdin.writableLength > RPC_FRAME_LIMIT * 2) throw new Error('worker_channel_unavailable'); child.stdin.write(text); };
    send({ type: 'init', readOnly: input.start.scope.readOnly, servers: input.servers.filter(s => !s.url).map(s => ({ id: localServerId(input.start.scope.deviceId, s.id), name: s.name, command: s.command, args: s.args })), mcpServerIds: input.start.scope.mcpServerIds });
    return { send, stop, exited };
  }
}
