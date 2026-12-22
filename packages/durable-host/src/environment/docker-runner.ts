// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { dockerShell } from './docker-shell.js';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import type { Context } from '@earendil-works/chord';
import { ExecutionError, err, ok, type ShellExecOptions, type ShellExecResult, type Result, type FileSystem, FileError } from '@earendil-works/pi-durable/env';
import type { ContainerSession, ConversationContainer, ConversationContainerRunner } from './contract.js';
import { PathPolicy } from './environment.js';
import { DockerFileRpc, type DockerCommandPort } from './docker-rpc.js';

export interface DockerConversationPort extends DockerCommandPort {
  check(): Promise<void>;
  configure(container: ConversationContainer): Promise<void>;
  close(): Promise<void>;
}
export const dockerEnvironmentDirectory = dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-durable/env/node')));

export class DockerConversationRunner implements ConversationContainerRunner {
  readonly kind = 'docker' as const;
  private readonly specifications = new Map<string, string>();
  private readonly services = new Map<string, DockerFileRpc>();
  constructor(private readonly port: DockerConversationPort) {}
  check(): Promise<void> { return this.port.check(); }

  async open(container: ConversationContainer): Promise<ContainerSession> {
    await this.port.configure(container);
    const specification = JSON.stringify(container);
    if (this.specifications.get(container.id) !== specification) {
      await this.services.get(container.id)?.close();
      this.specifications.set(container.id, specification);
    }
    const rpc = () => {
      if (this.specifications.get(container.id) !== specification) throw new FileError('permission_denied', 'Conversation environment was superseded');
      let service = this.services.get(container.id);
      if (!service || service.closed) {
        const created = new DockerFileRpc(this.port, container.id, () => { if (this.services.get(container.id) === created) this.services.delete(container.id); });
        this.services.set(container.id, created);
        service = created;
      }
      return service;
    };
    const handles = new Set<{ close(context: Context): Promise<void> }>();
    const cleanup = async (context: Context) => {
      await Promise.all([...handles].map(handle => handle.close(context)));
      handles.clear();
    };
    const files = new Proxy({ id: container.id, cwd: container.cwd } as FileSystem, { get: (target, name: keyof FileSystem) => {
      if (name === 'id' || name === 'cwd') return target[name];
      if (name === 'cleanup') return cleanup;
      return async (...args: unknown[]) => {
        const method = rpc().files()[name] as (...args: unknown[]) => Promise<Result<unknown, FileError>>;
        const result = await method(...args);
        if (result.ok && result.value && ['openBinaryReader', 'openTextLineReader', 'openDirReader', 'watch'].includes(name)) {
          const method = name === 'watch' ? 'stop' : 'close';
          const handle = result.value as Record<typeof method, (context: Context) => Promise<void>>;
          const close = handle[method].bind(handle);
          const owned = new Proxy(handle, { get: (target, property) => property === method ? async (context: Context) => {
            await close(context); handles.delete(cleanupHandle);
          } : Reflect.get(target, property) });
          const cleanupHandle = { close: (context: Context) => owned[method](context) };
          handles.add(cleanupHandle);
          return { ok: true, value: owned };
        }
        return result;
      };
    } });
    const policy = new PathPolicy(container);
    return {
      files, virtualPath: path => path,
      resolvePath: (path, follow, context) => rpc().call('resolvePath', [path, follow], context),
      withFileOperation: work => work(),
      shell: { exec: (command, options, context) => this.exec(container, policy, rpc, command, options, context), cleanup: async () => {} },
      cleanup,
    };
  }

  async close(): Promise<void> {
    await Promise.all([...this.services.values()].map(service => service.close()));
    this.specifications.clear();
    await this.port.close();
  }

  private async exec(container: ConversationContainer, policy: PathPolicy, rpc: () => DockerFileRpc, command: string | readonly string[], options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
    if (context.abortSignal?.aborted) return err(new ExecutionError('aborted', 'Command aborted'));
    if (options?.timeout !== undefined && (!Number.isFinite(options.timeout) || options.timeout <= 0)) return err(new ExecutionError('timeout', 'Invalid command timeout'));
    const cwd = policy.absolute(options?.cwd ?? container.cwd, container.cwd);
    const args = typeof command === 'string' ? ['/bin/bash', '--noprofile', '--norc', '-c', command] : [...command];
    if (!args.length) return err(new ExecutionError('spawn_error', 'Empty argv'));
    const environment = { PATH: '/project/.venv/bin:/usr/local/bin:/usr/bin:/bin', HOME: '/scratch', TMPDIR: '/scratch', ...options?.env };
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const callbackAbort = new AbortController();
    const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, callbackAbort.signal]) : callbackAbort.signal;
    let callbackError: unknown;
    const output = (stream: 'stdout' | 'stderr', text: string) => {
      try { options?.onOutput?.(text, context, { stream }); }
      catch (error) { callbackError = error; callbackAbort.abort(error); }
    };
    const spillPath = options?.spill ? `/scratch/shell-${randomUUID()}.log` : undefined;
    try {
      const result = await this.port.exec(container.id, ['/usr/bin/env', '-i', ...Object.entries(environment).map(([key, value]) => `${key}=${value}`),
        '/usr/local/bin/node', '--input-type=module', '-e', dockerShell, cwd, spillPath ?? '', JSON.stringify(options?.spill ?? {}), ...args], {
        signal, timeoutMs: options?.timeout === undefined ? undefined : options.timeout * 1000,
        onStdout: chunk => output('stdout', decoders.stdout.write(Buffer.from(chunk))),
        onStderr: chunk => output('stderr', decoders.stderr.write(Buffer.from(chunk))),
      });
      for (const stream of ['stdout', 'stderr'] as const) {
        const tail = decoders[stream].end();
        if (tail) output(stream, tail);
      }
      if (callbackError) return err(new ExecutionError('callback_error', String(callbackError)));
      const spilled = spillPath ? await rpc().call<boolean>('exists', [spillPath], BACKGROUND_CONTEXT) : undefined;
      if (result.exitCode === null) {
        const error = new ExecutionError(result.timedOut ? 'timeout' : 'aborted', 'Sandbox command terminated');
        if (spilled?.ok && spilled.value) error.spillPath = spillPath;
        return err(error);
      }
      return ok({ exitCode: result.exitCode, ...(spilled?.ok && spilled.value ? { spillPath } : {}) });
    } catch (error) { return err(new ExecutionError('spawn_error', String(error))); }
  }
}
