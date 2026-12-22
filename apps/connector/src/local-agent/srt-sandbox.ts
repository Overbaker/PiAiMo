// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENDORED_SRT_WIN_EXE, checkWindowsSandboxStatusAsync, getWindowsProfileReadStatusAsync, resolveSrtWin, type WindowsProfileGrantState, type WindowsWfpStatus } from '@anthropic-ai/sandbox-runtime';
import { canonicalJson, LOCAL_TOOL_KINDS, type LocalAgentRuntime } from '@aimo/contracts/executor';
import { privateDirectory, windowsSystemExecutable } from '../security.js';
import { localServerId, type RuntimePin } from './config.js';
import type { SandboxBackend, WorkerProcess } from './sandbox.js';
import { readFrames, writeFrame } from './limits.js';
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const supervisorPath = fileURLToPath(new URL('./srt-supervisor.js', import.meta.url));
const piPackagePath = fileURLToPath(new URL('../package.json', import.meta.resolve('@earendil-works/pi-coding-agent')));
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export interface SrtProbeFacts {
  platform: string; identityOk: boolean; userProvisioned: boolean; credPresent: boolean;
  wfpState: WindowsWfpStatus; profileGrantState: WindowsProfileGrantState; gitBash: boolean;
  selftest?: { rg?: boolean; fd?: boolean; identity: string; workspaceWriteAllowed: boolean; outsideWriteRefused: boolean; networkRefused: boolean };
}
export function evaluateSrtProbe(facts: SrtProbeFacts): Pick<LocalAgentRuntime, 'available' | 'reason' | 'operations'> {
  const unavailable = (reason: string) => ({ available: false, reason });
  if (facts.platform !== 'win32') return unavailable('sandbox_platform_unsupported');
  if (!facts.identityOk) return unavailable('sandbox_identity_mismatch');
  if (!facts.userProvisioned || !facts.credPresent || !['installed', 'cannot-read'].includes(facts.wfpState)) return unavailable('sandbox_not_installed');
  if (facts.profileGrantState !== 'none') return unavailable('sandbox_profile_grant_present');
  if (facts.selftest?.identity.toLowerCase() !== 'srt-sandbox') return unavailable('sandbox_selftest_failed:identity');
  if (facts.selftest.workspaceWriteAllowed !== true || facts.selftest.outsideWriteRefused !== true) return unavailable('sandbox_selftest_failed:filesystem');
  if (facts.selftest.networkRefused !== true) return unavailable('sandbox_selftest_failed:network');
  // read leads LOCAL_TOOL_KINDS; spelling it out satisfies the contract's non-empty operations tuple.
  return { available: true, operations: ['read', ...LOCAL_TOOL_KINDS.filter(kind => kind !== 'read' && (kind !== 'bash' || facts.gitBash) && (kind !== 'grep' || facts.selftest?.rg === true) && (kind !== 'find' || facts.selftest?.fd === true))] };
}
function readIdentity(): RuntimePin | undefined {
  return readLocalAgentIdentity(packageRoot, [VENDORED_SRT_WIN_EXE, piPackagePath, supervisorPath,
    fileURLToPath(new URL('./tool-executor.js', import.meta.url)), fileURLToPath(new URL('./limits.js', import.meta.url)), resolve(packageRoot, 'pi-tools/bin/rg.exe'), resolve(packageRoot, 'pi-tools/bin/fd.exe')]);
}
export function readLocalAgentIdentity(root: string, expectedPaths: string[]): RuntimePin | undefined {
  try {
    const path = resolve(root, 'local-agent.identity.json'); const identity = JSON.parse(readFileSync(path, 'utf8'));
    if (!identity || identity.schemaVersion !== 'aimo.local-agent/v1' || identity.srtVersion !== '0.0.81' || identity.piVersion !== '1.5.0' || !identity.files || typeof identity.files !== 'object' || Array.isArray(identity.files)) return undefined;
    const covered = new Set<string>();
    const key = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
    const required = new Set(expectedPaths.map(path => key(resolve(root, path))));
    if (!required.size || required.size !== expectedPaths.length || Object.keys(identity.files).length !== required.size) return undefined;
    for (const [relativePath, digest] of Object.entries(identity.files)) {
      // The manifest uses portable forward slashes; reject drive-relative paths and alternate streams too.
      if (!relativePath || isAbsolute(relativePath) || win32.isAbsolute(relativePath) || /[\\:]/.test(relativePath) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return undefined;
      const target = resolve(root, relativePath);
      if (!required.has(key(target)) || covered.has(key(target)) || sha256(readFileSync(target)) !== digest) return undefined;
      covered.add(key(target));
    }
    if ([...required].some(path => !covered.has(path))) return undefined;
    for (const [name, version] of [['@anthropic-ai/sandbox-runtime', identity.srtVersion], ['@earendil-works/pi-coding-agent', identity.piVersion]]) {
      if (JSON.parse(readFileSync(resolve(root, '../../node_modules', name, 'package.json'), 'utf8')).version !== version) return undefined;
    }
    return { image: 'sha256:' + sha256(canonicalJson(identity)), piVersion: identity.piVersion, validatedAt: statSync(path).mtime.toISOString(), protocolVersion: 2 };
  } catch { return undefined; }
}
export interface SandboxLayout { io: string; selftestWorkspace: string; root: string }
const ensurePrivate = (path: string) => existsSync(path) ? path : privateDirectory(path);
const icacls = (...args: string[]) => execFileSync(windowsSystemExecutable('icacls.exe'), args, { windowsHide: true, stdio: 'ignore' });
// Beneath the owner-only Connector directory, so no other local user can pre-create or alter these paths;
// the sandbox reaches io and the canary by full path (traverse privilege) without listing their parents.
function sandboxLayout(directory: string, now: number): SandboxLayout {
  const root = ensurePrivate(win32.join(directory, 'sandbox'));
  const io = ensurePrivate(win32.join(root, 'io')); icacls(io, '/grant', 'sandbox-runtime-users:(OI)(CI)RX');
  for (const name of readdirSync(io)) { const path = win32.join(io, name); if (now - statSync(path).mtimeMs > 3_600_000) rmSync(path, { force: true }); }
  return { root, io, selftestWorkspace: ensurePrivate(win32.join(root, 'selftest-workspace')) };
}
// Fresh each probe and modifiable by every authenticated user: only the write-restricted token can refuse it.
function canaryDirectory(layout: SandboxLayout): string {
  const path = win32.join(layout.root, 'canary-' + randomBytes(8).toString('hex'));
  mkdirSync(path);
  try { icacls(path, '/grant', '*S-1-5-11:(OI)(CI)M'); } catch (error) { rmSync(path, { recursive: true, force: true }); throw error; }
  return path;
}
function selftest(layout: SandboxLayout, canaryDir: string): Promise<SrtProbeFacts['selftest']> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [supervisorPath], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let result: SrtProbeFacts['selftest']; let failed = false; let done = false;
    const finish = (value?: SrtProbeFacts['selftest']) => { if (!done) { done = true; clearTimeout(timer); child.stdin.destroy(); resolve(value); } };
    const fail = () => { failed = true; child.kill(); };
    const timer = setTimeout(() => { fail(); finish(); }, 20_000);
    child.once('error', () => finish()); child.stdin.on('error', fail);
    readFrames(child.stdout, line => {
      if (result) throw new Error('selftest_invalid');
      const value = JSON.parse(line);
      if (!value || typeof value.identity !== 'string' || ['workspaceWriteAllowed', 'outsideWriteRefused', 'networkRefused'].some(key => typeof value[key] !== 'boolean')) throw new Error('selftest_invalid');
      result = value;
    }, fail);
    child.once('close', code => finish(!failed && code === 0 ? result : undefined));
    try { writeFrame(child.stdin, { type: 'launch', mode: 'selftest', workspace: layout.selftestWorkspace, readOnly: false, canaryDir, requestDirectory: layout.io }); } catch { fail(); }
  });
}
export class SrtWindowsSandbox implements SandboxBackend {
  private cached?: { key: string; expires: number; result: LocalAgentRuntime };
  private pending?: { key: string; value: Promise<LocalAgentRuntime> };
  private layout?: SandboxLayout;
  constructor(private readonly directory: string, private readonly clock: () => number = Date.now, private readonly gather: (pin?: RuntimePin) => Promise<SrtProbeFacts> = pin => this.facts(pin)) {}
  pin(_configured?: RuntimePin): RuntimePin | undefined { return readIdentity(); }
  private async facts(pin?: RuntimePin): Promise<SrtProbeFacts> {
    const facts: SrtProbeFacts = { platform: process.platform, identityOk: false, userProvisioned: false, credPresent: false, wfpState: 'absent', profileGrantState: 'unknown', gitBash: false };
    if (process.platform !== 'win32') return facts;
    const actual = this.pin(); facts.identityOk = !!actual && !!pin && canonicalJson(actual) === canonicalJson(pin);
    if (!facts.identityOk) return facts;
    const srtWin = resolveSrtWin({ path: VENDORED_SRT_WIN_EXE });
    try {
      const status = await checkWindowsSandboxStatusAsync({ srtWin });
      facts.userProvisioned = status.user.provisioned; facts.credPresent = status.user.credPresent; facts.wfpState = status.wfp.state;
      if (status.wfp.allowLoopback) facts.wfpState = 'loopback-mismatch';
    } catch { return facts; }
    try { facts.profileGrantState = (await getWindowsProfileReadStatusAsync({ srtWin })).state; } catch { return facts; }
    if (!facts.userProvisioned || !facts.credPresent || !['installed', 'cannot-read'].includes(facts.wfpState) || facts.profileGrantState !== 'none') return facts;
    facts.gitBash = !!process.env.ProgramFiles && existsSync(win32.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'));
    let canary: string | undefined;
    try {
      const layout = this.layout = sandboxLayout(this.directory, this.clock());
      facts.selftest = await selftest(layout, canary = canaryDirectory(layout));
    } catch { return facts; }
    finally { if (canary) rmSync(canary, { recursive: true, force: true }); }
    return facts;
  }
  async probe(pin?: RuntimePin): Promise<LocalAgentRuntime> {
    const key = canonicalJson(pin ?? null);
    if (this.cached?.key === key && this.clock() < this.cached.expires) return structuredClone(this.cached.result);
    if (this.pending?.key === key) return structuredClone(await this.pending.value);
    const value = (async () => {
      let state: ReturnType<typeof evaluateSrtProbe>;
      try { state = evaluateSrtProbe(await this.gather(pin)); }
      catch { state = { available: false, reason: 'sandbox_not_installed' }; }
      return { sandbox: 'srt-windows' as const, protocolVersion: 2 as const, mode: 'tool-executor' as const, srtVersion: '0.0.81', ...(pin ? { piVersion: pin.piVersion, runtimeDigest: pin.image } : {}), ...state };
    })();
    this.pending = { key, value };
    const result = await value;
    if (this.pending?.value === value) { this.cached = { key, expires: this.clock() + 600_000, result }; this.pending = undefined; }
    return structuredClone(result);
  }
  start(input: Parameters<SandboxBackend['start']>[0], onFrame: Parameters<SandboxBackend['start']>[1]): WorkerProcess {
    const timing: NonNullable<WorkerProcess['timing']> = {};
    let spawnedAt: number | undefined; let loadedAt: number | undefined;
    let child: ChildProcess | undefined; let stopped = false; let settled = false;
    let resolveExit!: (code: number | null) => void;
    const exited = new Promise<number | null>(resolve => { resolveExit = resolve; });
    const finish = (code: number | null) => { if (!settled) { settled = true; resolveExit(code); } };
    const wait = (ms: number) => new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), ms);
      void exited.then(() => { clearTimeout(timer); resolve(true); });
    });
    let stopping: Promise<boolean> | undefined;
    const stop = () => stopping ??= (async () => {
      stopped = true;
      if (!child) { finish(null); return true; }
      child.stdin?.end();
      if (await wait(10_000)) return true;
      child.kill(); return await wait(1000);
    })();
    const send = (frame: Record<string, unknown>) => {
      if (stopped || settled || !child?.stdin) throw new Error('worker_channel_unavailable');
      writeFrame(child.stdin, frame);
    };
    void (async () => {
      const state = await this.probe(input.pin);
      if (stopped) return;
      if (!state.available || !state.operations?.includes(input.start.operation.kind)) throw new Error(state.reason ?? 'sandbox_operation_unavailable');
      spawnedAt = performance.now();
      child = spawn(process.execPath, [supervisorPath], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      child.once('error', () => { void stop(); }); child.once('close', code => finish(code));
      child.stdin!.on('error', () => { void stop(); });
      readFrames(child.stdout!, line => {
        const frame: unknown = JSON.parse(line);
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error('worker_frame_invalid');
        const value = frame as Record<string, unknown>;
        if (value.type === 'loaded') { loadedAt = performance.now(); timing.supervisorLoadedMs = loadedAt - spawnedAt!; return; }
        if (value.type === 'ready' && loadedAt !== undefined) timing.loadedReadyMs = performance.now() - loadedAt;
        onFrame(value);
      }, () => { void stop(); });
      writeFrame(child.stdin!, { type: 'launch', mode: 'execute', workspace: input.workspace.path, readOnly: input.start.scope.readOnly, requestDirectory: this.layout!.io });
      send({ type: 'init', workspace: input.workspace.path, readOnly: input.start.scope.readOnly, servers: input.servers.filter(s => !s.url).map(s => ({ id: localServerId(input.start.scope.deviceId, s.id), name: s.name, command: s.command, args: s.args })), mcpServerIds: input.start.scope.mcpServerIds });
    })().catch(() => { if (child) void stop(); else finish(null); });
    return { send, stop, exited, timing };
  }
  async releaseWorkspace(path: string): Promise<'released' | 'pending' | 'failed'> {
    return (await import('./srt-acl.js')).releaseWindowsWorkspace(path);
  }
  async stopContainer(_name: string): Promise<boolean> { return true; }
}
