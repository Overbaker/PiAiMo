// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { BashOperations, EditOperations, ReadOperations, ToolDefinition, WriteOperations } from '@earendil-works/pi-coding-agent';
import { SANDBOX_PROJECT_ROOT, type ProjectSandbox, type SandboxExecOptions, type SandboxExecResult } from '../sandbox/contract.js';

type PiSdk = typeof import('@earendil-works/pi-coding-agent');

/** D3/D4: a single bash invocation is killed after 600 s; a shorter model-requested timeout is honoured. */
export const SANDBOX_BASH_TIMEOUT_MS = 600_000;
const FILE_OPERATION_TIMEOUT_MS = 120_000;
/**
 * Largest file the file tools load. The sandbox keeps only a bounded tail of each command's output (8 MiB by
 * default), so larger files are refused instead of being read truncated; bash can still inspect them in parts.
 */
const MAX_READ_BYTES = 8 * 1024 * 1024 - 1;
const sandboxNote = ' Runs inside this project\'s isolated sandbox: paths are sandbox paths, relative paths resolve against ' + SANDBOX_PROJECT_ROOT + ' (the project folder). It never reaches Rhino, Grasshopper or the AiMo service.';

function failure(result: SandboxExecResult, what: string): Error {
  const detail = result.stderr.toString('utf8').trim().slice(0, 1000);
  return new Error(result.timedOut ? `${what}: timed out in the project sandbox` : `${what}${detail ? ': ' + detail : ''}`);
}

/** Pi file/command operations that execute only through `sandbox.exec` for one project. No command filtering (D4). */
export function sandboxOperations(sandbox: ProjectSandbox, projectId: string) {
  const exec = (argv: string[], options: SandboxExecOptions = {}) => sandbox.exec(projectId, argv, { timeoutMs: FILE_OPERATION_TIMEOUT_MS, ...options });
  const checked = async (argv: string[], what: string, options?: SandboxExecOptions) => {
    const result = await exec(argv, options);
    if (result.exitCode !== 0) throw failure(result, what);
    return result;
  };
  const readFile = async (path: string) => {
    // The size goes to stderr first, so a result that does not match it is known to be incomplete.
    const result = await exec(['sh', '-c', 'size=$(stat -L -c %s -- "$1") || exit 1; printf %s "$size" >&2; [ "$size" -le "$2" ] || exit 3; exec cat -- "$1"', '_', path, String(MAX_READ_BYTES)]);
    if (result.exitCode === 3) throw new Error(`${path} is larger than 8 MiB; inspect it in parts with bash instead.`);
    if (result.exitCode !== 0) throw failure(result, `Cannot read ${path}`);
    if (String(result.stdout.length) !== result.stderr.toString('utf8').trim()) throw new Error(`${path} could not be read completely; inspect it with bash instead.`);
    return result.stdout;
  };
  const writeFile = async (path: string, content: string) => {
    await checked(['sh', '-c', 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', '_', path], `Cannot write ${path}`, { stdin: content });
  };
  const read: ReadOperations = {
    readFile,
    access: async path => { await checked(['test', '-r', path], `File not found or not readable: ${path}`); },
    detectImageMimeType: async path => {
      const result = await exec(['head', '-c', '16', '--', path]);
      return result.exitCode === 0 ? imageMimeType(result.stdout) : null;
    },
  };
  const write: WriteOperations = {
    writeFile,
    mkdir: async dir => { await checked(['mkdir', '-p', '--', dir], `Cannot create directory ${dir}`); },
  };
  const edit: EditOperations = {
    readFile, writeFile,
    access: async path => { await checked(['sh', '-c', 'test -r "$1" && test -w "$1"', '_', path], `File not found or not writable: ${path}`); },
  };
  const bash: BashOperations = {
    exec: async (command, _cwd, { onData, signal, timeout }) => {
      // The container's working directory is always the project root; Pi's session cwd is that same path.
      const timeoutMs = timeout && timeout > 0 ? Math.min(timeout * 1000, SANDBOX_BASH_TIMEOUT_MS) : SANDBOX_BASH_TIMEOUT_MS;
      if (signal?.aborted) throw new Error('aborted');
      const result = await sandbox.exec(projectId, ['bash', '-lc', command], { timeoutMs, onData, ...(signal ? { signal } : {}) });
      if (signal?.aborted) throw new Error('aborted');
      if (result.timedOut) throw new Error(`timeout:${Math.round(timeoutMs / 1000)}`);
      if (result.exitCode === null) throw new Error('The command was interrupted because the project sandbox stopped.');
      return { exitCode: result.exitCode };
    },
  };
  return { read, write, edit, bash };
}

/** JPEG, PNG, GIF and WebP by signature; anything else is read as text (the same set Pi's own reader sends as images). */
function imageMimeType(head: Buffer): string | null {
  if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff && head[3] !== 0xf7) return 'image/jpeg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Pi's own read / write / edit / bash definitions (unchanged schemas, truncation and editing) on the project sandbox. */
export function sandboxToolDefinitions(sdk: PiSdk, sandbox: ProjectSandbox, projectId: string): ToolDefinition[] {
  const operations = sandboxOperations(sandbox, projectId);
  const definitions = [
    sdk.createReadToolDefinition(SANDBOX_PROJECT_ROOT, { operations: operations.read }),
    sdk.createWriteToolDefinition(SANDBOX_PROJECT_ROOT, { operations: operations.write }),
    sdk.createEditToolDefinition(SANDBOX_PROJECT_ROOT, { operations: operations.edit }),
    // No PI_* session variables: nothing about the service leaks into the sandbox environment.
    sdk.createBashToolDefinition(SANDBOX_PROJECT_ROOT, { operations: operations.bash, exposeSessionEnvironment: false }),
  ] as unknown as ToolDefinition[];
  return definitions.map(definition => ({ ...definition, description: definition.description + sandboxNote }));
}
