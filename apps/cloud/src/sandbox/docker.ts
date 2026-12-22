// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, chown, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { SANDBOX_PROJECT_ROOT } from './contract.js';
import type { ProjectSandbox, SandboxExecOptions, SandboxExecResult } from './contract.js';
import { SANDBOX_GID, SANDBOX_UID } from './config.js';
import type { ProjectSandboxConfig } from './config.js';
import { SandboxDockerError, SandboxInvalidProjectError, SandboxQuotaExceededError, SandboxQuotaMeasurementError, SandboxUnavailableError } from './errors.js';

const LABEL = 'org.aimo.sandbox';
const LABEL_PROJECT = 'org.aimo.sandbox.project';
const SCANNER_LABEL = 'org.aimo.sandbox.scanner';
const SCANNER_SCOPE = 'org.aimo.sandbox.scanner.scope';
// Managers sharing this process must not reap one another's active scanners.
const activeScanners = new Set<string>();
const LABEL_SPEC = 'org.aimo.sandbox.spec';
const EXEC_WRAPPER = '/usr/local/bin/aimo-exec';
const KILL_HELPER = '/usr/local/bin/aimo-kill';
const READY_MARKER = '/tmp/.aimo-ready';
const USER = `${SANDBOX_UID}:${SANDBOX_GID}`;
/** A running container confirmed this recently is trusted without another `docker inspect`. */
const RUNNING_TRUST_MS = 5_000;
const DOCKER_COMMAND_TIMEOUT_MS = 120_000;
/** Grace period for the in-container kill before the docker client itself is killed. */
const KILL_GRACE_MS = 5_000;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** docker exec errors that mean the command never started because the container is gone or stopped. */
const CONTAINER_GONE = /^Error response from daemon: (No such container|[Cc]ontainer [^\n]* is not running|[Cc]ontainer [^\n]* is restarting)/;

interface DockerResult { code: number | null; stdout: string; stderr: string }

interface ProjectState {
  readonly projectId: string;
  readonly container: string;
  /** Serialises ensure/stop/remove for this project. */
  lock: Promise<void>;
  /** In-flight ensure shared by concurrent callers. */
  ensuring?: Promise<void>;
  runningVerifiedAt: number;
  /** Bumped on stop/remove so in-flight execs report exitCode null. */
  generation: number;
  active: number;
  lastUsedAt: number;
  idleTimer?: NodeJS.Timeout;
  usageBytes?: number;
  usageCheckedAt: number;
  usageCheck?: Promise<void>;
}

/** Stable, docker-safe key for a project id. */
export function sandboxProjectKey(projectId: string): string {
  return createHash('sha256').update(projectId, 'utf8').digest('hex').slice(0, 16);
}

export function sandboxContainerName(projectId: string): string {
  return `aimo-sbx-${sandboxProjectKey(projectId)}`;
}

/** Environment for the docker CLI process only; nothing of it is forwarded into containers. */
function dockerClientEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' };
  for (const name of ['HOME', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'XDG_RUNTIME_DIR']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Keeps the last `limit` bytes of a stream. */
class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly limit: number) {}
  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.chunks.length > 1 && this.size - this.chunks[0]!.length >= this.limit) this.size -= this.chunks.shift()!.length;
  }
  toBuffer(): Buffer {
    const all = Buffer.concat(this.chunks, this.size);
    return all.length > this.limit ? all.subarray(all.length - this.limit) : all;
  }
}

export interface SandboxMount {
  readonly source: string;
  readonly target: string;
  readonly readOnly: boolean;
}
export interface DockerSandboxLayout {
  namespace: string;
  mounts: ReadonlyMap<string, readonly SandboxMount[]>;
}

export class DockerProjectSandbox implements ProjectSandbox {
  private readonly states = new Map<string, ProjectState>();
  private readonly env = dockerClientEnv();
  /** Hash of the run options and the image id, stored as a container label; a mismatch recreates the container. */
  private spec = '';
  private infrastructure?: Promise<void>;
  private scannerCleanup?: Promise<void>;

  constructor(readonly config: ProjectSandboxConfig, private readonly layout?: DockerSandboxLayout) {
    if (/[,:]/.test(config.dataDirectory)) throw new SandboxUnavailableError(`Sandbox data directory must not contain ',' or ':': ${config.dataDirectory}`);
    if (config.enabled) {
      void this.ensureScannerCleanup().catch(() => undefined);
      void this.adoptRunningContainers().catch(() => undefined);
    }
  }

  projectDirectory(projectId: string): string {
    this.validate(projectId);
    const mounts = this.layout?.mounts.get(projectId);
    if (this.layout && !mounts) throw new SandboxUnavailableError('Conversation mount table is not configured');
    return mounts?.find(mount => mount.target === '/project')?.source ?? join(this.config.dataDirectory, 'projects', projectId);
  }

  async checkUsage(projectId: string): Promise<void> {
    await this.assertUnderCap(this.state(projectId));
  }

  check(): Promise<void> { return this.ensureInfrastructure(); }

  invalidateMounts(projectId: string): void {
    const state = this.states.get(projectId);
    if (state) state.runningVerifiedAt = 0;
  }

  private containerSpec(projectId: string): string {
    return this.layout ? createHash('sha256').update(this.spec).update(JSON.stringify(this.layout.mounts.get(projectId))).digest('hex').slice(0, 16) : this.spec;
  }

  async ensure(projectId: string): Promise<void> {
    const state = this.state(projectId);
    if (Date.now() - state.runningVerifiedAt < RUNNING_TRUST_MS) return;
    if (!state.ensuring) {
      state.ensuring = this.locked(state, () => this.ensureLocked(state)).finally(() => { state.ensuring = undefined; });
    }
    return state.ensuring;
  }

  async exec(projectId: string, argv: string[], options: SandboxExecOptions = {}): Promise<SandboxExecResult> {
    if (argv.length === 0) throw new TypeError('sandbox exec needs a command');
    const state = this.state(projectId);
    state.active += 1;
    this.clearIdle(state);
    try {
      await this.ensure(projectId);
      await this.assertUnderCap(state, options.signal);
      let result = await this.execOnce(state, argv, options);
      if (result.containerGone) {
        state.runningVerifiedAt = 0;
        await this.ensure(projectId);
        result = await this.execOnce(state, argv, options);
      }
      // Report a measured quota violation to the command that caused it, not only its successor.
      await this.scheduleUsageCheck(state, options.signal);
      await this.assertUnderCap(state, options.signal);
      return result.result;
    } finally {
      state.active -= 1;
      state.lastUsedAt = Date.now();
      this.scheduleIdle(state);
    }
  }

  async stop(projectId: string): Promise<void> {
    const state = this.state(projectId);
    this.clearIdle(state);
    await this.locked(state, async () => {
      state.generation += 1;
      state.runningVerifiedAt = 0;
      const result = await this.docker(['stop', '--time', '5', state.container]);
      if (result.code !== 0 && !/No such container/i.test(result.stderr)) throw new SandboxDockerError(['stop', state.container], result.code, result.stderr);
    });
  }

  async remove(projectId: string): Promise<void> {
    const state = this.state(projectId);
    this.clearIdle(state);
    await this.locked(state, async () => {
      state.generation += 1;
      state.runningVerifiedAt = 0;
      const result = await this.docker(['rm', '--force', '--volumes', state.container]);
      if (result.code !== 0 && !/No such container/i.test(result.stderr)) throw new SandboxDockerError(['rm', state.container], result.code, result.stderr);
      state.usageBytes = undefined;
      state.usageCheckedAt = 0;
    });
    if (state.active === 0) this.states.delete(projectId);
  }

  // ---- lifecycle ------------------------------------------------------------------------------------------------

  private async ensureLocked(state: ProjectState): Promise<void> {
    if (Date.now() - state.runningVerifiedAt < RUNNING_TRUST_MS) return;
    await this.ensureInfrastructure();
    await this.prepareFolder(state.projectId);
    for (const mount of this.layout?.mounts.get(state.projectId) ?? []) if (!mount.readOnly && mount.target !== '/project') await this.prepareDirectory(mount.source);
    const inspect = await this.docker(['container', 'inspect', '--format', `{{.State.Running}} {{index .Config.Labels "${LABEL_SPEC}"}}`, state.container]);
    let started = false;
    if (inspect.code === 0) {
      const [running, spec] = inspect.stdout.trim().split(' ');
      if (spec !== this.containerSpec(state.projectId)) {
        // Image or run options changed (e.g. a new sandbox release): the container holds no state outside /project.
        await this.checked(['rm', '--force', state.container]);
        await this.checked(this.runArgs(state));
        started = true;
      } else if (running !== 'true') {
        await this.checked(['start', state.container]);
        started = true;
      }
    } else if (/No such (container|object)/i.test(inspect.stderr)) {
      const created = await this.docker(this.runArgs(state));
      if (created.code !== 0) {
        // Another service instance may have created it concurrently.
        if (!/already in use/i.test(created.stderr)) throw new SandboxDockerError(['run', state.container], created.code, created.stderr);
        await this.checked(['start', state.container]);
      }
      started = true;
    } else {
      throw new SandboxDockerError(['container', 'inspect', state.container], inspect.code, inspect.stderr);
    }
    if (started) await this.waitReady(state);
    state.runningVerifiedAt = Date.now();
    state.lastUsedAt = Date.now();
    this.scheduleIdle(state);
  }

  private async waitReady(state: ProjectState): Promise<void> {
    const tries = Math.ceil(this.config.startTimeoutMs / 200);
    const script = `i=0; while [ ! -e ${READY_MARKER} ]; do i=$((i+1)); [ "$i" -gt ${tries} ] && exit 1; sleep 0.2; done`;
    const result = await this.docker(['exec', '-u', USER, state.container, '/bin/sh', '-c', script], this.config.startTimeoutMs + 10_000);
    if (result.code !== 0) throw new SandboxDockerError(['exec', 'wait-ready', state.container], result.code, result.stderr || 'sandbox did not become ready');
  }

  /** Network, image and docker itself; checked once per process (failures are re-checked on the next call). */
  private ensureInfrastructure(): Promise<void> {
    if (!this.config.enabled) throw new SandboxUnavailableError('Project sandbox is disabled (AIMO_SANDBOX_ENABLED=0); agent file and command tools are unavailable.');
    if (!this.infrastructure) {
      this.infrastructure = this.checkInfrastructure();
      this.infrastructure.catch(() => { this.infrastructure = undefined; });
    }
    return this.infrastructure;
  }

  private async checkInfrastructure(): Promise<void> {
    const version = await this.docker(['version', '--format', '{{.Server.Version}}']);
    if (version.code !== 0) throw new SandboxUnavailableError(`Docker is not usable for project sandboxes: ${version.stderr.trim().slice(0, 300)}`);
    const image = await this.docker(['image', 'inspect', '--format', '{{.Id}}', this.config.image]);
    if (image.code !== 0) throw new SandboxUnavailableError(`Sandbox image ${this.config.image} is not present; build it with deploy/sandbox/build.sh.`);
    this.spec = createHash('sha256').update(JSON.stringify(this.runOptions('<dir>'))).update(this.config.image).update(image.stdout.trim()).digest('hex').slice(0, 16);
    const bridgeFormat = '{{index .Options "com.docker.network.bridge.name"}}';
    // Fail closed: only deploy/sandbox/firewall.sh creates the network, after installing the rules that confine it.
    const network = await this.docker(['network', 'inspect', '--format', bridgeFormat, this.config.network]);
    if (network.code !== 0) throw new SandboxUnavailableError(`Sandbox network ${this.config.network} is missing; run aimo-sandbox-firewall.service (deploy/sandbox/firewall.sh), which creates it with its firewall rules.`);
    const bridge = network.stdout.trim();
    if (network.code !== 0 || bridge !== this.config.bridgeName) {
      // The host firewall (deploy/sandbox/firewall.sh) matches the bridge interface name; any other name is unprotected.
      throw new SandboxUnavailableError(`Sandbox network ${this.config.network} uses bridge '${bridge}', expected '${this.config.bridgeName}'; recreate it with deploy/sandbox/firewall.sh.`);
    }
  }

  /** Creates <data>/projects/<id> (mode 0755) owned by the sandbox user. */
  private async prepareFolder(projectId: string): Promise<void> {
    await this.prepareDirectory(this.projectDirectory(projectId));
  }

  private async prepareDirectory(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
    const info = await stat(directory);
    if (info.uid === SANDBOX_UID && info.gid === SANDBOX_GID) return;
    await chmod(directory, 0o755);
    if (process.getuid?.() === 0) {
      await chown(directory, SANDBOX_UID, SANDBOX_GID);
      return;
    }
    // Unprivileged service: a one-shot container with only CHOWN changes the owner of this folder, nothing else.
    await this.checked(['run', '--rm', '--network', 'none', '--user', '0:0', '--cap-drop', 'ALL', '--cap-add', 'CHOWN',
      '--security-opt', 'no-new-privileges', '--read-only', '--mount', `type=bind,source=${directory},target=${SANDBOX_PROJECT_ROOT}`,
      '--entrypoint', 'chown', this.config.image, `${USER}`, SANDBOX_PROJECT_ROOT]);
  }

  private runOptions(directory: string): string[] {
    const c = this.config;
    return [
      '--init', '--network', c.network, '--hostname', 'sandbox',
      '--read-only', '--tmpfs', `/tmp:rw,exec,nosuid,nodev,size=${c.tmpfsSize},mode=1777`,
      '--user', USER, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--cpus', c.cpus, '--memory', c.memory, '--memory-swap', c.memory, '--pids-limit', String(c.pidsLimit),
      '--mount', `type=bind,source=${directory},target=${SANDBOX_PROJECT_ROOT}`, '--workdir', SANDBOX_PROJECT_ROOT,
      '--restart', 'no', '--log-opt', 'max-size=1m', '--log-opt', 'max-file=1',
    ];
  }

  private runArgs(state: ProjectState): string[] {
    return ['run', '--detach', '--name', state.container,
      '--label', `${LABEL}=1`, '--label', `${LABEL_PROJECT}=${state.projectId}`, '--label', `${LABEL_SPEC}=${this.containerSpec(state.projectId)}`,
      ...(this.layout ? ['--label', `org.aimo.sandbox.namespace=${this.layout.namespace}`] : []),
      ...this.runOptions(this.projectDirectory(state.projectId)),
      ...(this.layout?.mounts.get(state.projectId) ?? []).filter(mount => mount.target !== '/project')
        .flatMap(mount => ['--mount', `type=bind,source=${mount.source},target=${mount.target}${mount.readOnly ? ',readonly' : ''}`]),
      this.config.image];
  }

  // ---- exec -----------------------------------------------------------------------------------------------------

  private execOnce(state: ProjectState, argv: string[], options: SandboxExecOptions): Promise<{ result: SandboxExecResult; containerGone: boolean }> {
    // Checked here because ensure and the cap check await; the listener below would miss an abort that already fired.
    if (options.signal?.aborted) return Promise.resolve({ result: { exitCode: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: false }, containerGone: false });
    const token = randomBytes(12).toString('hex');
    const generation = state.generation;
    const timeoutMs = options.timeoutMs ?? this.config.execTimeoutMs;
    const stdout = new TailBuffer(this.config.maxRetainedOutputBytes);
    const stderr = new TailBuffer(this.config.maxRetainedOutputBytes);
    let stdoutBytes = 0;
    let killed = false;
    let timedOut = false;
    return new Promise((resolve, reject) => {
      const child = spawn(this.config.dockerBinary,
        ['exec', '--interactive', '--user', USER, '--workdir', SANDBOX_PROJECT_ROOT, state.container, EXEC_WRAPPER, token, ...argv],
        { env: this.env, stdio: ['pipe', 'pipe', 'pipe'] });
      let clientKill: NodeJS.Timeout | undefined;
      const kill = (): void => {
        if (killed) return;
        killed = true;
        // Killing the docker client does not stop the process inside the container; kill its sessions there. The
        // helper's record lives in agent-writable /tmp: when it cannot confirm the kill, the whole container stops.
        void this.docker(['exec', '--user', USER, state.container, KILL_HELPER, token], 30_000)
          .then(result => { if (result.code !== 0) return this.stop(state.projectId); })
          .catch(() => this.stop(state.projectId)).catch(() => undefined);
        clientKill = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
        clientKill.unref();
      };
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
      timer.unref();
      const onAbort = (): void => kill();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const onChunk = (sink: TailBuffer) => (chunk: Buffer): void => {
        sink.push(chunk);
        options.onData?.(chunk);
      };
      child.stdout.on('data', (chunk: Buffer) => { stdoutBytes += chunk.length; options.onStdout?.(chunk); onChunk(stdout)(chunk); });
      child.stderr.on('data', (chunk: Buffer) => { options.onStderr?.(chunk); onChunk(stderr)(chunk); });
      child.stdin.on('error', () => undefined); // EPIPE when the command does not read stdin
      child.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        reject(error.code === 'ENOENT'
          ? new SandboxUnavailableError(`docker CLI '${this.config.dockerBinary}' not found; project sandboxes are unavailable.`, { cause: error })
          : error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (clientKill) clearTimeout(clientKill);
        options.signal?.removeEventListener('abort', onAbort);
        const err = stderr.toBuffer();
        const containerGone = !killed && stdoutBytes === 0 && code !== 0 && CONTAINER_GONE.test(err.toString('utf8'));
        const stopped = generation !== state.generation;
        resolve({
          containerGone: containerGone && !stopped,
          result: { exitCode: killed || stopped ? null : code, stdout: stdout.toBuffer(), stderr: err, timedOut },
        });
      });
      const input = options.stdin;
      if (input && typeof input === 'object' && Symbol.asyncIterator in input) {
        void (async () => {
          try {
            for await (const chunk of input) {
              if (child.stdin.destroyed) break;
              if (!child.stdin.write(chunk)) await new Promise<void>(resolve => {
                child.stdin.once('drain', resolve); child.stdin.once('close', resolve);
              });
            }
            child.stdin.end();
          } catch { kill(); }
        })();
      } else child.stdin.end(input);

    });
  }

  // ---- data cap -------------------------------------------------------------------------------------------------

  private async assertUnderCap(state: ProjectState, signal?: AbortSignal): Promise<void> {
    if (state.usageCheck) await state.usageCheck;
    if (state.usageBytes === undefined) await this.measureUsage(state, signal);
    if (state.usageBytes! <= this.config.maxProjectBytes) return;
    // Over the cap: re-measure (files may have been removed by the service) at most every few seconds.
    if (Date.now() - state.usageCheckedAt > 5_000) await this.measureUsage(state, signal);
    if (state.usageBytes !== undefined && state.usageBytes > this.config.maxProjectBytes) {
      throw new SandboxQuotaExceededError(state.usageBytes, this.config.maxProjectBytes);
    }
  }

  private async scheduleUsageCheck(state: ProjectState, signal?: AbortSignal): Promise<void> {
    // A cached measurement (including an overlapping command's in-flight scan) can precede this
    // command's writes. Always scan after completion so crossing the quota cannot report success.
    if (state.usageCheck) await state.usageCheck;
    state.usageCheck = this.measureUsage(state, signal).finally(() => { state.usageCheck = undefined; });
    return state.usageCheck;
  }

  /** Fast scan as the sandbox user; permission denial or a stopped container gets a fresh read-only scan.
   * The normal sandbox still has zero capabilities. Only the fixed du process in the ephemeral
   * scanner receives DAC_READ_SEARCH, with no network and only this project's read-only bind. */
  private async measureUsage(state: ProjectState, signal?: AbortSignal): Promise<void> {
    // Invalidate before awaiting: a failed/partial scan must never leave the stale lower figure usable.
    state.usageBytes = undefined;
    state.usageCheckedAt = 0;
    try {
      let result = await this.docker(['exec', '--user', USER, state.container, '/usr/bin/du', '-s', '-x', '-B1', SANDBOX_PROJECT_ROOT], 120_000, signal);
      const containerGone = result.code !== 0 && CONTAINER_GONE.test(result.stderr);
      if (containerGone) state.runningVerifiedAt = 0;
      if (result.code !== 0 && (containerGone || /Permission denied/i.test(result.stderr))) {
        await this.ensureScannerCleanup();
        const scope = sandboxProjectKey(this.config.dataDirectory);
        const scanner = `aimo-scan-${scope}-${randomBytes(12).toString('hex')}`;
        activeScanners.add(scanner);
        try {
          result = await this.docker(['run', '--rm', '--name', scanner,
            '--label', `${SCANNER_LABEL}=1`, '--label', `${SCANNER_SCOPE}=${scope}`,
            '--network', 'none', '--user', '0:0', '--cap-drop', 'ALL', '--cap-add', 'DAC_READ_SEARCH',
            '--security-opt', 'no-new-privileges', '--read-only',
            '--cpus', this.config.cpus, '--memory', this.config.memory, '--memory-swap', this.config.memory, '--pids-limit', String(this.config.pidsLimit),
            '--mount', `type=bind,source=${this.projectDirectory(state.projectId)},target=${SANDBOX_PROJECT_ROOT},readonly`,
            '--entrypoint', '/usr/bin/du', this.config.image, '-s', '-x', '-B1', SANDBOX_PROJECT_ROOT], 120_000, signal);
        } finally {
          // A killed Docker client does not kill its container. Cleanup has its own deadline and
          // never inherits the cancelled command signal. --rm may already have removed it.
          try { await this.removeScanner(scanner); }
          finally { activeScanners.delete(scanner); }
        }
      }
      const match = /^(\d+)[ \t]+\/project$/.exec(result.stdout.trim());
      const bytes = match ? Number(match[1]) : NaN;
      if (result.code !== 0 || result.stderr.trim() || !Number.isSafeInteger(bytes) || bytes < 0) throw new SandboxQuotaMeasurementError();
      state.usageBytes = bytes;
      state.usageCheckedAt = Date.now();
    } catch (cause) {
      if (cause instanceof SandboxQuotaMeasurementError) throw cause;
      throw new SandboxQuotaMeasurementError({ cause });
    }
  }

  private ensureScannerCleanup(): Promise<void> {
    if (!this.scannerCleanup) this.scannerCleanup = this.cleanupOrphanedScanners().catch(error => {
      this.scannerCleanup = undefined; throw error;
    });
    return this.scannerCleanup;
  }

  private async removeScanner(name: string): Promise<void> {
    const removed = await this.docker(['rm', '--force', name], 10_000);
    if (removed.code !== 0 && !/No such container/i.test(removed.stderr))
      throw new SandboxDockerError(['rm', '--force', name], removed.code, removed.stderr);
  }

  private async cleanupOrphanedScanners(): Promise<void> {
    const scope = sandboxProjectKey(this.config.dataDirectory);
    const listed = await this.docker(['ps', '-a', '--filter', `label=${SCANNER_LABEL}=1`,
      '--filter', `label=${SCANNER_SCOPE}=${scope}`, '--format', '{{.Names}}'], 10_000);
    if (listed.code !== 0) throw new SandboxDockerError(['ps', 'scanners'], listed.code, listed.stderr);
    const pattern = new RegExp(`^aimo-scan-${scope}-[0-9a-f]{24}$`);
    for (const name of new Set(listed.stdout.split('\n').map(value => value.trim()))) {
      if (pattern.test(name) && !activeScanners.has(name)) await this.removeScanner(name);
    }
  }

  // ---- idle stop ------------------------------------------------------------------------------------------------

  private scheduleIdle(state: ProjectState): void {
    this.clearIdle(state);
    if (state.active > 0 || state.runningVerifiedAt === 0) return;
    const due = state.lastUsedAt + this.config.idleStopMs - Date.now();
    state.idleTimer = setTimeout(() => {
      state.idleTimer = undefined;
      if (state.active > 0) return;
      if (Date.now() - state.lastUsedAt < this.config.idleStopMs) { this.scheduleIdle(state); return; }
      void this.stop(state.projectId).catch(() => undefined);
    }, Math.max(0, due));
    state.idleTimer.unref();
  }

  private clearIdle(state: ProjectState): void {
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = undefined;
  }

  /** Sandboxes left running by a previous service process get a fresh idle timer. */
  private async adoptRunningContainers(): Promise<void> {
    const listed = await this.docker(['ps', '--filter', `label=${LABEL}=1`, ...(this.layout ? ['--filter', `label=org.aimo.sandbox.namespace=${this.layout.namespace}`] : ['--filter', 'label!=org.aimo.sandbox.namespace']), '--format', `{{.Label "${LABEL_PROJECT}"}}`]);
    if (listed.code !== 0) return;
    for (const projectId of listed.stdout.split('\n').map((line) => line.trim()).filter((line) => PROJECT_ID.test(line))) {
      const state = this.state(projectId);
      if (state.runningVerifiedAt === 0) {
        state.runningVerifiedAt = 1; // known running, but re-inspected on the next ensure
        state.lastUsedAt = Date.now();
        this.scheduleIdle(state);
      }
    }
  }

  // ---- helpers --------------------------------------------------------------------------------------------------

  private validate(projectId: string): void {
    if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new SandboxInvalidProjectError(String(projectId));
  }

  private state(projectId: string): ProjectState {
    this.validate(projectId);
    if (!this.config.enabled) throw new SandboxUnavailableError('Project sandbox is disabled (AIMO_SANDBOX_ENABLED=0); agent file and command tools are unavailable.');
    let state = this.states.get(projectId);
    if (!state) {
      state = { projectId, container: this.layout ? `aimo-${this.layout.namespace}-${sandboxProjectKey(projectId)}` : sandboxContainerName(projectId), lock: Promise.resolve(), runningVerifiedAt: 0, generation: 0, active: 0, lastUsedAt: 0, usageCheckedAt: 0 };
      this.states.set(projectId, state);
    }
    return state;
  }

  private locked<T>(state: ProjectState, fn: () => Promise<T>): Promise<T> {
    const run = state.lock.then(fn, fn);
    state.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  private async checked(args: string[]): Promise<DockerResult> {
    const result = await this.docker(args);
    if (result.code !== 0) throw new SandboxDockerError(args, result.code, result.stderr);
    return result;
  }

  private docker(args: string[], timeoutMs = DOCKER_COMMAND_TIMEOUT_MS, signal?: AbortSignal): Promise<DockerResult> {
    if (signal?.aborted) return Promise.resolve({ code: null, stdout: '', stderr: 'Docker command cancelled.' });
    return new Promise((resolve, reject) => {
      const child = spawn(this.config.dockerBinary, args, { env: this.env, stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let cancelled = false, timedOut = false;
      const abort = () => { cancelled = true; child.kill('SIGKILL'); };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
      timer.unref();
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        reject(error.code === 'ENOENT'
          ? new SandboxUnavailableError(`docker CLI '${this.config.dockerBinary}' not found; project sandboxes are unavailable.`, { cause: error })
          : error);
      });
      child.on('close', (code) => {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        resolve({ code: cancelled || timedOut ? null : code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
      });
    });
  }
}
