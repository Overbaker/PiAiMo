// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime';
import { readFrames, writeLine } from './limits.js';
export function pinnedPath(env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): string {
  const system = env.SystemRoot; const programs = env.ProgramFiles;
  return [
    system && win32.join(system, 'System32'), system,
    system && win32.join(system, 'System32', 'WindowsPowerShell', 'v1.0'),
    programs && win32.join(programs, 'PowerShell', '7'),
    programs && win32.join(programs, 'Git', 'bin'), programs && win32.join(programs, 'Git', 'usr', 'bin'),
  ].filter((path): path is string => !!path && win32.isAbsolute(path) && exists(path)).join(';');
}
// No denyRead: srt must open each target as the owner to stamp it, and every path worth hiding (profile, ProgramData\AiMo) is already unreadable to the sandbox account.
export function srtSessionConfig(input: { workspace: string; readOnly: boolean; srtWinPath: string }): SandboxRuntimeConfig {
  if (!win32.isAbsolute(input.workspace)) throw new Error('sandbox_path_invalid');
  return { network: { allowedDomains: [], deniedDomains: [] }, filesystem: { denyRead: [], allowWrite: input.readOnly ? [] : [input.workspace], denyWrite: [] }, windows: { srtWin: { path: input.srtWinPath } } };
}
async function main(): Promise<void> {
  const { SandboxManager, VENDORED_SRT_WIN_EXE } = await import('@anthropic-ai/sandbox-runtime');
  const piVersion: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve('@earendil-works/pi-coding-agent')), 'utf8')).version;
  process.env.PATH = pinnedPath(process.env);
  const abort = new AbortController();
  let launch: { mode: 'execute' | 'selftest'; workspace: string; readOnly: boolean; requestDirectory: string; canaryDir?: string } | undefined;
  let init: Record<string, unknown> | undefined; let child: ChildProcess | undefined; let childClosed: Promise<number | null> | undefined;
  let initialized: Promise<void> | undefined; let requestPath: string | undefined; let stopping = false;
  // A graceful end (stdin EOF) lets a running executor exit by itself; cancel and failures kill its tree.
  const finish = async (code: number | null = 70, graceful = false) => {
    if (stopping) return; stopping = true;
    if (!graceful || !child) { abort.abort(); child?.kill(); }
    await initialized?.catch(() => {});
    if (childClosed) { const result = await childClosed; if (code === null) code = result; }
    // Each cleanup runs on its own: a stuck request file must not skip reset, nor reset failure keep the file.
    if (requestPath) for (let attempt = 0; attempt < 3 && existsSync(requestPath); attempt++) { try { rmSync(requestPath, { force: true }); } catch { await new Promise(resolve => setTimeout(resolve, 200)); } }
    if (requestPath && existsSync(requestPath)) code = 70;
    if (initialized) { try { await SandboxManager.reset(); } catch { code = 70; } }
    process.stdout.end(() => process.exit(code ?? 70));
  };
  const fail = () => { void finish(70); };
  process.stdout.on('error', fail); process.once('SIGTERM', fail); process.once('SIGINT', fail);
  async function spawnSandboxed(args: string): Promise<void> {
    await initialized; abort.signal.throwIfAborted();
    const command = quote(process.execPath) + ' ' + quote(fileURLToPath(new URL('./tool-executor.js', import.meta.url))) + ' ' + args;
    const { argv, env } = await SandboxManager.wrapWithSandboxArgv(command, 'cmd', undefined, abort.signal, launch!.workspace);
    abort.signal.throwIfAborted();
    if (!argv[0]) throw new Error('sandbox_command_invalid');
    child = spawn(argv[0], argv.slice(1), { shell: false, env, cwd: launch!.workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    childClosed = new Promise(resolve => { child!.once('close', code => resolve(code)); });
    child.once('error', fail);
    readFrames(child.stdout!, line => {
      if (requestPath && line === '{"type":"loaded"}') { rmSync(requestPath, { force: true }); writeLine(process.stdout, line); return; }
      writeLine(process.stdout, line);
    }, fail);
    void childClosed.then(code => finish(code));
  }
  readFrames(process.stdin, line => {
    if (stopping) return;
    const frame: unknown = JSON.parse(line);
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error('frame_invalid');
    const value = frame as Record<string, unknown>;
    if (!launch) {
      if (value.type !== 'launch' || (value.mode !== 'execute' && value.mode !== 'selftest') || typeof value.workspace !== 'string' || typeof value.readOnly !== 'boolean' || typeof value.requestDirectory !== 'string' || !win32.isAbsolute(value.requestDirectory)) throw new Error('launch_invalid');
      if (value.mode === 'selftest' && (typeof value.canaryDir !== 'string' || !win32.isAbsolute(value.canaryDir))) throw new Error('canary_invalid');
      launch = { mode: value.mode, workspace: value.workspace, readOnly: value.readOnly, requestDirectory: value.requestDirectory, ...(typeof value.canaryDir === 'string' ? { canaryDir: value.canaryDir } : {}) };
      initialized = SandboxManager.initialize(srtSessionConfig({ workspace: launch.workspace, readOnly: launch.readOnly, srtWinPath: VENDORED_SRT_WIN_EXE }));
      void initialized.catch(fail);
      if (launch.mode === 'selftest') void spawnSandboxed('--selftest ' + quote(launch.canaryDir!)).catch(fail);
    } else if (launch.mode === 'execute' && !init && value.type === 'init') {
      if (value.workspace !== launch.workspace || value.readOnly !== launch.readOnly) throw new Error('init_scope_mismatch');
      init = value;
      void initialized!.then(() => { if (!stopping) writeLine(process.stdout, JSON.stringify({ type: 'ready', piVersion, protocolVersion: 2, mode: 'tool-executor' })); }).catch(fail);
    } else if (init && !requestPath && value.type === 'execute') {
      requestPath = win32.join(launch.requestDirectory, randomBytes(16).toString('hex') + '.json');
      writeFileSync(requestPath, JSON.stringify({ init, execute: value }), { flag: 'wx' });
      void spawnSandboxed('--request ' + quote(requestPath)).catch(fail);
    } else if (value.type === 'cancel') { void finish(70); }
    else throw new Error('frame_invalid');
  }, fail, () => { void finish(null, true); });
}
function quote(path: string): string { if (/["%!\x00\r\n]/.test(path)) throw new Error('sandbox_path_invalid'); return '"' + path + '"'; }
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) void main().catch(() => process.exit(70));
