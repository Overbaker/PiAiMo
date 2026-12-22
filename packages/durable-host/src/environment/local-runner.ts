// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readlink, realpath } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { Context } from '@earendil-works/chord';
import { err, ok, ExecutionError, FileError, type ShellExecOptions, type ShellExecResult, type Result } from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import type { ContainerSession, ConversationContainer, ConversationContainerRunner, ConversationMount, ResolvedContainerPath } from './contract.js';
import { PathPolicy } from './environment.js';
import { localWatch } from './local-watch.js';

const within = (path: string, root: string) => path === root || path.startsWith(root + '/');

/** Linux fixture runner. Bubblewrap is an installed OS utility, never a fallback to an unrestricted host shell. */
export class LocalDirectoryRunner implements ConversationContainerRunner {
  readonly kind = 'fixture' as const;
  private readonly conversations = new Map<string, { project: string; scratch: string }>();
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly bubblewrap = '/usr/bin/bwrap') {}

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.pending.then(operation, operation);
    this.pending = run.then(() => undefined, () => undefined);
    return run;
  }

  open(container: ConversationContainer): Promise<ContainerSession> {
    return this.exclusive(async () => {
      const mounts: ConversationMount[] = [];
      for (const mount of container.mounts) {
        if (!mount.readOnly) await mkdir(mount.source, { recursive: true });
        const source = await realpath(mount.source);
        if (!(await lstat(source)).isDirectory()) throw new Error('Mount source must be a directory');
        if (mounts.some(other => within(source, other.source) || within(other.source, source))) {
          throw new Error('Local mount sources must not overlap');
        }
        mounts.push({ ...mount, source });
      }
      const project = mounts.find(mount => mount.target === '/project')!;
      const scratch = mounts.find(mount => mount.target === '/scratch')!;
      const existing = this.conversations.get(container.id);
      if (existing && (existing.project !== project.source || existing.scratch !== scratch.source)) {
        throw new Error('Conversation writable mounts cannot change');
      }
      for (const [id, other] of this.conversations) {
        if (id === container.id) continue;
        if ([other.project, other.scratch].some(source => within(source, scratch.source) || within(scratch.source, source)) ||
          within(project.source, other.scratch) || within(other.scratch, project.source)) {
          throw new Error('Scratch directory already belongs to another conversation or overlaps its project');
        }
      }
      this.conversations.set(container.id, { project: project.source, scratch: scratch.source });
      const spec = { ...container, mounts };
      const policy = new PathPolicy(spec);
      const files = new NodeExecutionEnv({ cwd: project.source });
      const shell = new NodeExecutionEnv({ cwd: project.source, shellEnv: { PATH: '/usr/bin:/bin' } });
      shell.createTempFile = async (options, context) => {
        const path = join(scratch.source, (options?.prefix ?? '') + randomUUID() + (options?.suffix ?? ''));
        const created = await files.writeFile(path, '', context);
        return created.ok ? ok(path) : created;
      };
      const virtualPath = (path: string) => {
        const mount = mounts.find(mount => within(path, mount.source));
        if (!mount) throw new FileError('permission_denied', 'Path is outside the local mount table');
        return mount.target + path.slice(mount.source.length);
      };
      const resolvePath = async (path: string, followFinalLink: boolean, context: Context): Promise<Result<ResolvedContainerPath, FileError>> => {
        try {
          let current = path;
          for (let links = 0; links <= 40; links++) {
            if (context.abortSignal?.aborted) return err(new FileError('aborted', 'aborted', path));
            const mount = policy.mount(current);
            const segments = current.slice(mount.target.length).split('/').filter(Boolean);
            let native = mount.source;
            let restarted = false;
            for (let index = 0; index < segments.length; index++) {
              native = join(native, segments[index]!);
              let info;
              try { info = await lstat(native); }
              catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                return ok({ path: join(native, ...segments.slice(index + 1)), canonicalPath: current });
              }
              if (info.isSymbolicLink() && (followFinalLink || index < segments.length - 1)) {
                const target = await readlink(native);
                const parent = posix.dirname(mount.target + '/' + segments.slice(0, index + 1).join('/'));
                current = posix.resolve(parent, target, ...segments.slice(index + 1));
                policy.mount(current);
                restarted = true;
                break;
              }
            }
            if (!restarted) return ok({ path: native, canonicalPath: current });
          }
          return err(new FileError('invalid', 'Too many symbolic links', path));
        } catch (error) {
          return err(error instanceof FileError ? error : new FileError('unknown', String(error), path));
        }
      };
      const watchers = new Set<{ stop(context: Context): Promise<void> }>();
      files.watch = async (targets, onChange, context) => {
        const result = await localWatch(targets, onChange, context, {
          virtualPath, resolvePath, exclusive: operation => this.exclusive(operation),
        });
        if (result.ok) watchers.add(result.value);
        return result;
      };
      return {
        files, virtualPath, resolvePath,
        withFileOperation: operation => this.exclusive(operation),
        shell: {
          exec: (command, options, context) => this.exclusive(() => this.exec(spec, shell, virtualPath, command, options, context)),
          cleanup: context => shell.cleanup(context),
        },
        cleanup: async context => {
          await shell.cleanup(context);
          await files.cleanup(context);
          for (const watcher of watchers) await watcher.stop(context);
          watchers.clear();
        },
      };
    });
  }

  private async exec(
    container: ConversationContainer, shell: NodeExecutionEnv, virtualPath: (path: string) => string,
    command: string | readonly string[], options: ShellExecOptions | undefined, context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    if (typeof command !== 'string' && command.length === 0) return err(new ExecutionError('spawn_error', 'Empty argv'));
    const args = [
      '--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
      '--clearenv', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
      '--symlink', 'usr/bin', '/bin', '--ro-bind', '/dev/null', '/dev/null',
      '--dir', '/aimo', '--dir', '/aimo/skills', '--dir', '/aimo/host',
    ];
    for (const mount of container.mounts) args.push(mount.readOnly ? '--ro-bind' : '--bind', mount.source, mount.target);
    args.push('--remount-ro', '/', '--chdir', options?.cwd ?? container.cwd,
      '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'HOME', '/scratch', '--setenv', 'TMPDIR', '/scratch');
    for (const [name, value] of Object.entries(options?.env ?? {})) args.push('--setenv', name, value);
    args.push('--', ...(typeof command === 'string' ? ['/bin/bash', '--noprofile', '--norc', '-c', command] : command));
    let diagnostic = '';
    const result = await shell.exec([this.bubblewrap, ...args], {
      ...options, cwd: undefined, inheritEnv: false, env: { PATH: '/usr/bin:/bin' },
      onOutput: (text, context, info) => {
        if (info.stream === 'stderr') diagnostic = (diagnostic + text).slice(-4096);
        options?.onOutput?.(text, context, info);
      },
    }, context);
    if (result.ok && result.value.exitCode !== 0 && diagnostic.startsWith('bwrap:')) {
      return err(new ExecutionError('spawn_error', diagnostic.trim()));
    }
    if (result.ok) return ok({ ...result.value, ...(result.value.spillPath ? { spillPath: virtualPath(result.value.spillPath) } : {}) });
    if (result.error.spillPath) result.error.spillPath = virtualPath(result.error.spillPath);
    return result;
  }
}
