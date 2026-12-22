// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { isAbsolute, posix } from 'node:path';
import type { Context } from '@earendil-works/chord';
import {
  err, ok, FileError, ExecutionError,
  type BinaryReader, type DirReader, type ExecutionEnv, type FileInfo, type FileWatcher,
  type Result, type ShellExecOptions, type ShellExecResult, type TextLineReader, type FileChange, type WatchTarget,
} from '@earendil-works/pi-durable/env';
import { HOST_PAGE_ROOT } from '@aimo/host-api';
import type {
  ContainerSession, ConversationContainer, ConversationContainerRunner, ConversationEnvironmentOptions,
} from './contract.js';

const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const within = (path: string, root: string) => path === root || path.startsWith(root + '/');

export function conversationContainer(options: ConversationEnvironmentOptions): ConversationContainer {
  for (const value of [options.conversationId, options.skills.bundleHash, options.host.snapshotId]) {
    if (!identifier.test(value)) throw new Error('Invalid conversation, bundle or snapshot identifier');
  }
  const mounts = [
    { source: options.projectDirectory, target: '/project', readOnly: false },
    { source: options.scratchDirectory, target: '/scratch', readOnly: false },
    { source: options.skills.directory, target: `/aimo/skills/${options.skills.bundleHash}`, readOnly: true },
    // The current snapshot's pages are at a stable path, so prompt sections that name them do not change with the snapshot.
    { source: options.host.directory, target: HOST_PAGE_ROOT, readOnly: true },
    { source: options.conversationPages.directory, target: '/aimo/conversation', readOnly: true },
  ];
  for (const mount of mounts) {
    if (!isAbsolute(mount.source) || mount.source.includes('\0')) throw new Error('Mount sources must be absolute directories');
    Object.freeze(mount);
  }
  const container = { id: options.conversationId, cwd: options.cwd ?? '/project', mounts: Object.freeze(mounts) };
  new PathPolicy(container).absolute(container.cwd, '/project');
  return Object.freeze(container);
}

export class PathPolicy {
  constructor(private readonly container: ConversationContainer) {}

  absolute(path: string, cwd: string): string {
    if (!path || path.includes('\0') || path.includes('\\') || path.startsWith('~') || path.includes('://') || path.split('/').includes('..')) {
      throw new FileError('permission_denied', 'Path traversal is refused', path);
    }
    const absolute = posix.resolve(cwd, path);
    this.mount(absolute);
    return absolute;
  }

  mount(path: string) {
    const mount = this.container.mounts.find(entry => within(path, entry.target));
    if (!mount) throw new FileError('permission_denied', 'Path is outside the conversation mounts', path);
    return mount;
  }

  writable(path: string, protectRoot = false): void {
    const mount = this.mount(path);
    if (mount.readOnly || (protectRoot && path === mount.target)) {
      throw new FileError('permission_denied', 'Mount is read-only or its root is protected', path);
    }
  }
}

export async function createConversationEnvironment(
  options: ConversationEnvironmentOptions, runner: ConversationContainerRunner,
): Promise<ExecutionEnv> {
  const container = conversationContainer(options);
  return new ConversationExecutionEnv(container, await runner.open(container));
}

class ConversationExecutionEnv implements ExecutionEnv {
  readonly id: string;
  cwd: string;
  private readonly policy: PathPolicy;
  private readonly temporary = new Set<string>();

  constructor(private readonly container: ConversationContainer, private readonly session: ContainerSession) {
    this.id = container.id;
    this.cwd = container.cwd;
    this.policy = new PathPolicy(container);
  }

  private async attempt<T>(context: Context, operation: () => Promise<Result<T, FileError>>): Promise<Result<T, FileError>> {
    if (context.abortSignal?.aborted) return err(new FileError('aborted', 'aborted'));
    try { return await operation(); }
    catch (error) {
      return err(error instanceof FileError ? error : new FileError('unknown', String(error)));
    }
  }

  private async path(path: string, context: Context, write = false, followFinalLink = true, protectRoot = false) {
    const absolute = this.policy.absolute(path, this.policy.absolute(this.cwd, '/project'));
    if (write) this.policy.writable(absolute, protectRoot);
    const resolved = await this.session.resolvePath(absolute, followFinalLink, context);
    if (!resolved.ok) throw resolved.error;
    this.policy.mount(resolved.value.canonicalPath);
    if (write) this.policy.writable(resolved.value.canonicalPath, protectRoot);
    return resolved.value.path;
  }

  private file<T>(path: string, context: Context, operation: (path: string) => Promise<Result<T, FileError>>, write = false, followFinalLink = true, protectRoot = false) {
    return this.session.withFileOperation(() => this.attempt(context, async () => operation(await this.path(path, context, write, followFinalLink, protectRoot))));
  }

  private info(info: FileInfo): FileInfo {
    return { ...info, path: this.session.virtualPath(info.path) };
  }

  absolutePath(path: string, context: Context) {
    return this.attempt(context, async () => ok(this.policy.absolute(path, this.policy.absolute(this.cwd, '/project'))));
  }

  joinPath(parts: string[], context: Context) {
    return this.attempt(context, async () => {
      let joined = parts[0] ?? '.';
      const root = this.policy.mount(this.policy.absolute(joined, this.cwd)).target;
      for (const part of parts.slice(1)) {
        if (part.includes('\0') || part.includes('\\') || part.includes('://') || part.startsWith('~')) {
          throw new FileError('permission_denied', 'Invalid path component', part);
        }
        for (const component of part.split('/').filter(Boolean)) {
          joined = posix.join(joined, component);
          if (this.policy.mount(this.policy.absolute(joined, this.cwd)).target !== root) {
            throw new FileError('permission_denied', 'Cannot traverse across mount roots', part);
          }
        }
      }
      return ok(joined);
    });
  }

  readTextFile(path: string, context: Context) {
    return this.file(path, context, native => this.session.files.readTextFile(native, context));
  }
  readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context) {
    return this.file(path, context, native => this.session.files.readTextLines(native, options, context));
  }
  readBinaryFile(path: string, context: Context) {
    return this.file(path, context, native => this.session.files.readBinaryFile(native, context));
  }
  openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
    return this.file(path, context, native => this.session.files.openTextLineReader(native, context));
  }
  openBinaryReader(path: string, options: { noFollow?: boolean } | undefined, context: Context): Promise<Result<BinaryReader, FileError>> {
    return this.file(path, context, async native => {
      const result = await this.session.files.openBinaryReader(native, options, context);
      if (!result.ok) return result;
      const reader = result.value;
      return ok({
        info: async (context: Context) => {
          const result = await reader.info(context);
          return result.ok ? ok(this.info(result.value)) : result;
        },
        read: reader.read.bind(reader), scanLines: reader.scanLines.bind(reader), close: reader.close.bind(reader),
      });
    }, false, !options?.noFollow);
  }
  writeFile(path: string, content: string | Uint8Array, context: Context) {
    return this.file(path, context, native => this.session.files.writeFile(native, content, context), true);
  }
  appendFile(path: string, content: string | Uint8Array, context: Context) {
    return this.file(path, context, native => this.session.files.appendFile(native, content, context), true);
  }
  truncateFile(path: string, size: number, context: Context) {
    return this.file(path, context, native => this.session.files.truncateFile(native, size, context), true);
  }
  flushFile(path: string, context: Context) {
    return this.file(path, context, native => this.session.files.flushFile(native, context), true);
  }
  renameFile(source: string, destination: string, context: Context) {
    return this.session.withFileOperation(() => this.attempt(context, async () => {
      const from = await this.path(source, context, true, false, true);
      const to = await this.path(destination, context, true, false, true);
      return this.session.files.renameFile(from, to, context);
    }));
  }
  fileInfo(path: string, context: Context) {
    return this.file(path, context, async native => {
      const result = await this.session.files.fileInfo(native, context);
      return result.ok ? ok(this.info(result.value)) : result;
    }, false, false);
  }
  listDir(path: string, context: Context) {
    return this.file(path, context, async native => {
      const result = await this.session.files.listDir(native, context);
      return result.ok ? ok(result.value.map(info => this.info(info))) : result;
    });
  }
  openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
    return this.file(path, context, async native => {
      const result = await this.session.files.openDirReader(native, context);
      if (!result.ok) return result;
      const reader = result.value;
      return ok({
        next: (maxEntries: number, context: Context) => this.session.withFileOperation(() => this.attempt(context, async () => {
          await this.path(path, context);
          const result = await reader.next(maxEntries, context);
          return result.ok ? ok({ ...result.value, entries: result.value.entries.map(info => this.info(info)) }) : result;
        })),
        close: reader.close.bind(reader),
      });
    });
  }
  watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void, context: Context): Promise<Result<FileWatcher, FileError>> {
    return this.session.withFileOperation(() => this.attempt(context, async () => {
      const mapped: WatchTarget[] = [];
      const originals: string[] = [];
      for (const target of targets) {
        mapped.push({ ...target, path: await this.path(target.path, context) });
        originals.push(this.policy.absolute(target.path, this.cwd));
      }
      return this.session.files.watch(mapped, change => {
        if (!('paths' in change)) { onChange(change); return; }
        const paths = new Set(change.paths.map(path => this.session.virtualPath(path)));
        for (const path of change.paths) {
          for (let index = 0; index < mapped.length; index++) {
            if (within(path, mapped[index]!.path)) paths.add(originals[index]! + path.slice(mapped[index]!.path.length));
          }
        }
        onChange({ kind: 'paths', paths: [...paths] });
      }, context);
    }));
  }
  canonicalPath(path: string, context: Context) {
    return this.file(path, context, async native => {
      const result = await this.session.files.canonicalPath(native, context);
      return result.ok ? ok(this.session.virtualPath(result.value)) : result;
    });
  }
  exists(path: string, context: Context) {
    return this.file(path, context, native => this.session.files.exists(native, context));
  }
  createDir(path: string, options: { recursive?: boolean } | undefined, context: Context) {
    return this.file(path, context, native => this.session.files.createDir(native, options, context), true);
  }
  remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined, context: Context) {
    return this.file(path, context, native => this.session.files.remove(native, options, context), true, false, true);
  }
  createTempDir(prefix: string | undefined, context: Context) {
    return this.attempt(context, async () => {
      const path = `/scratch/${this.tempName(prefix ?? 'tmp-')}`;
      const result = await this.createDir(path, undefined, context);
      if (!result.ok) return result;
      this.temporary.add(path);
      return ok(path);
    });
  }
  createTempFile(options: { prefix?: string; suffix?: string } | undefined, context: Context) {
    return this.attempt(context, async () => {
      const path = `/scratch/${this.tempName(options?.prefix ?? 'tmp-', options?.suffix ?? '')}`;
      const result = await this.writeFile(path, '', context);
      if (!result.ok) return result;
      this.temporary.add(path);
      return ok(path);
    });
  }
  private tempName(prefix: string, suffix = '') {
    if ([prefix, suffix].some(part => part.includes('/') || part.includes('\\') || part.includes('\0'))) {
      throw new FileError('invalid', 'Temporary names must not contain path separators');
    }
    return prefix + randomUUID() + suffix;
  }
  async exec(command: string | readonly string[], options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
    if (context.abortSignal?.aborted) return err(new ExecutionError('aborted', 'aborted'));
    try {
      const cwd = this.policy.absolute(options?.cwd ?? this.cwd, this.policy.absolute(this.cwd, '/project'));
      await this.path(cwd, context);
      return await this.session.shell.exec(command, { ...options, cwd }, context);
    } catch (error) {
      return err(new ExecutionError('spawn_error', error instanceof Error ? error.message : String(error)));
    }
  }
  async cleanup(context: Context): Promise<void> {
    try {
      for (const path of this.temporary) await this.remove(path, { recursive: true, force: true }, context);
      this.temporary.clear();
    } finally { await this.session.cleanup(context); }
  }
}
