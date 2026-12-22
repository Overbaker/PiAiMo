// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Ajv } from 'ajv';
import { isReadOnlyLocalToolKind } from '@aimo/contracts/executor';
import { writeFrame } from './limits.js';
export function assertPinnedShell(kind: 'bash' | 'powershell', resolvedPath: string, env: NodeJS.ProcessEnv): void {
  const paths = kind === 'bash'
    ? [env.ProgramFiles && win32.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe')]
    : [env.SystemRoot && win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), env.ProgramFiles && win32.join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe')];
  if (!win32.isAbsolute(resolvedPath) || !paths.some(path => path && win32.isAbsolute(path) && win32.normalize(path).toLowerCase() === win32.normalize(resolvedPath).toLowerCase())) throw new Error('shell_not_pinned');
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype; }
interface Server { id: string; name: string; command: string; args: string[] }
// Set before importing Pi: its tools directory is captured at module initialization.
export function configurePiToolEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  env.PI_OFFLINE = '1';
  env.PI_CODING_AGENT_DIR = fileURLToPath(new URL('../../pi-tools/', import.meta.url));
}
export async function makeTools(workspace: string): Promise<{
  read: ReturnType<typeof import('@earendil-works/pi-coding-agent').createReadTool>;
  grep: ReturnType<typeof import('@earendil-works/pi-coding-agent').createGrepTool>;
  find: ReturnType<typeof import('@earendil-works/pi-coding-agent').createFindTool>;
  ls: ReturnType<typeof import('@earendil-works/pi-coding-agent').createLsTool>;
  write: ReturnType<typeof import('@earendil-works/pi-coding-agent').createWriteTool>;
  edit: ReturnType<typeof import('@earendil-works/pi-coding-agent').createEditTool>;
  bash: ReturnType<typeof import('@earendil-works/pi-coding-agent').createBashTool>;
  powershell: ReturnType<typeof import('@earendil-works/pi-coding-agent').createPowerShellTool>;
}> {
  configurePiToolEnvironment();
  const pi = await import('@earendil-works/pi-coding-agent');
  return { read: pi.createReadTool(workspace), grep: pi.createGrepTool(workspace), find: pi.createFindTool(workspace), ls: pi.createLsTool(workspace), write: pi.createWriteTool(workspace), edit: pi.createEditTool(workspace), bash: pi.createBashTool(workspace), powershell: pi.createPowerShellTool(workspace) };
}
async function main(): Promise<void> {
  configurePiToolEnvironment();
  if (process.argv[2] === '--selftest') {
    const canary = process.argv[3]; if (!canary || !win32.isAbsolute(canary)) throw new Error('canary_invalid');
    let workspaceWriteAllowed = false; let outsideWriteRefused = false; let networkRefused = false;
    const own = win32.join(process.cwd(), 'selftest-' + process.pid);
    try { writeFileSync(own, 'ok'); rmSync(own); workspaceWriteAllowed = true; } catch { /* reported */ }
    // Only an access refusal proves the token; a missing or odd canary is a failed self-test.
    try { writeFileSync(win32.join(canary, 'outside-' + process.pid), 'canary'); } catch (error) { outsideWriteRefused = ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''); }
    try { await fetch('https://1.1.1.1', { signal: AbortSignal.timeout(3000) }); } catch { networkRefused = true; }
    const binaryPresent = (name: string) => spawnSync(resolve(process.env.PI_CODING_AGENT_DIR!, 'bin', name + '.exe'), ['--version'], { timeout: 5000, windowsHide: true }).status === 0;
    process.stdout.write(JSON.stringify({ rg: binaryPresent('rg'), fd: binaryPresent('fd'), identity: userInfo().username, workspaceWriteAllowed, outsideWriteRefused, networkRefused }) + '\n', () => process.exit(0)); return;
  }
  // srt-win does not forward stdin, so the supervisor hands over one request file; cancellation kills the process tree.
  const requestPath = process.argv[2] === '--request' ? process.argv[3] : undefined;
  if (!requestPath || !win32.isAbsolute(requestPath)) throw new Error('request_invalid');
  const request: unknown = JSON.parse(readFileSync(requestPath, 'utf8'));
  writeFrame(process.stdout, { type: 'loaded' });
  const pi = await import('@earendil-works/pi-coding-agent');
  const { McpClient, StdioTransport } = await import('@earendil-works/pi-mcp');
  const validators = new Ajv({ strict: false, allErrors: false, validateFormats: false });
  let config: { workspace: string; readOnly: boolean; servers: Server[] } | undefined;
  let tools: Awaited<ReturnType<typeof makeTools>> | undefined;
  let effectDispatched = false;
  const abort = new AbortController();
  const fail = () => { abort.abort(); process.exit(70); };
  process.stdout.on('error', fail);
  async function execute(frame: Record<string, unknown>): Promise<Record<string, unknown>> {
    const operation = frame.operation;
    if (!config || !tools || !object(operation) || typeof operation.kind !== 'string' || !object(operation.arguments)) throw new Error('operation_invalid');
    const argumentsValue = operation.arguments;
    if (config.readOnly && !isReadOnlyLocalToolKind(operation.kind)) throw new Error('readonly_operation_refused');
    abort.signal.throwIfAborted();
    if (operation.kind === 'mcp_list' || operation.kind === 'mcp_call') {
      const selected = config.servers.filter(s => !operation.serverId || s.id === operation.serverId);
      if (operation.kind === 'mcp_call' && selected.length !== 1) throw new Error('mcp_scope_invalid');
      const servers = [];
      for (const server of selected) {
        const client = new McpClient({ name: 'aimo-tool-executor', version: '2' });
        const cancel = () => { void client.close().catch(() => {}); };
        abort.signal.addEventListener('abort', cancel, { once: true });
        try {
          abort.signal.throwIfAborted();
          const env = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]]));
          await client.connect(new StdioTransport({ command: server.command, args: server.args, cwd: config.workspace, inheritEnv: false, env }));
          const catalog = await client.listTools({ signal: abort.signal });
          if (operation.kind === 'mcp_list') servers.push({ serverId: server.id, name: server.name, tools: catalog });
          else {
            const tool = catalog.find(t => t.name === argumentsValue.toolName);
            const args = argumentsValue.arguments ?? {};
            if (!tool || !object(args) || !validators.compile(tool.inputSchema)(args)) throw new Error('mcp_arguments_invalid');
            abort.signal.throwIfAborted(); effectDispatched = true;
            return { ...await client.callTool(tool.name, args, { signal: abort.signal }) };
          }
        } finally { abort.signal.removeEventListener('abort', cancel); await client.close(); }
      }
      return { servers };
    }
    if (!Object.hasOwn(tools, operation.kind)) throw new Error('tool_arguments_invalid');
    const tool = tools[operation.kind as keyof typeof tools];
    if (!validators.compile(tool.parameters)(operation.arguments)) throw new Error('tool_arguments_invalid');
    if (operation.kind === 'bash' || operation.kind === 'powershell') {
      assertPinnedShell(operation.kind, operation.kind === 'bash' ? pi.getShellConfig().shell : pi.getPowerShellConfig().shell, process.env);
      const timeout = operation.arguments.timeout;
      operation.arguments.timeout = typeof timeout === 'number' ? Math.min(600, Math.max(1, timeout)) : 600;
    }
    abort.signal.throwIfAborted(); effectDispatched = !isReadOnlyLocalToolKind(operation.kind);
    return await tool.execute(String(frame.executionId), operation.arguments as never, abort.signal) as unknown as Record<string, unknown>;
  }
  if (!object(request) || !object(request.init) || !object(request.execute)) throw new Error('request_invalid');
  const init = request.init, frame = request.execute;
  if (typeof init.workspace !== 'string' || !win32.isAbsolute(init.workspace) || typeof init.readOnly !== 'boolean' || !Array.isArray(init.servers) || !Array.isArray(init.mcpServerIds)) throw new Error('init_invalid');
  const mcpServerIds = init.mcpServerIds as unknown[];
  const servers = init.servers.map((server: unknown): Server => {
    if (!object(server) || typeof server.id !== 'string' || typeof server.name !== 'string' || typeof server.command !== 'string' || !Array.isArray(server.args) || server.args.some(a => typeof a !== 'string') || !mcpServerIds.includes(server.id)) throw new Error('mcp_scope_invalid');
    return { id: server.id, name: server.name, command: server.command, args: server.args as string[] };
  });
  if (frame.type !== 'execute' || typeof frame.executionId !== 'string' || !frame.executionId) throw new Error('frame_invalid');
  config = { workspace: init.workspace, readOnly: init.readOnly, servers }; tools = await makeTools(config.workspace);
  const result = await execute(frame).then(value => ({ type: 'result', executionId: frame.executionId, ok: value.isError !== true, result: value }), () => ({ type: 'result', executionId: frame.executionId, ok: false, unknown: effectDispatched, error: 'tool_execution_failed' }));
  writeFrame(process.stdout, result); process.stdout.end(() => process.exit(0));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) void main().catch(() => process.exit(70));
