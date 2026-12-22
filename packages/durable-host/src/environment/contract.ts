// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Context } from '@earendil-works/chord';
import type { ExecutionEnv, FileError, FileSystem, Result, Shell } from '@earendil-works/pi-durable/env';

export interface ConversationMount {
  readonly source: string;
  readonly target: string;
  readonly readOnly: boolean;
}

export interface ConversationContainer {
  readonly id: string;
  readonly cwd: string;
  readonly mounts: readonly ConversationMount[];
}

export interface ResolvedContainerPath {
  readonly path: string;
  readonly canonicalPath: string;
}

export interface ContainerSession {
  readonly files: FileSystem;
  readonly shell: Shell;
  resolvePath(path: string, followFinalLink: boolean, context: Context): Promise<Result<ResolvedContainerPath, FileError>>;
  virtualPath(path: string): string;
  withFileOperation<T>(operation: () => Promise<T>): Promise<T>;
  cleanup(context: Context): Promise<void>;
}

/** open must reuse the conversation's container and enforce the mount table in the kernel for shell commands. */
export interface ConversationContainerRunner {
  readonly kind?: 'docker' | 'fixture';
  check?(): Promise<void>;
  close?(): Promise<void>;
  open(container: ConversationContainer): Promise<ContainerSession>;
}

export interface ConversationEnvironmentOptions {
  readonly conversationId: string;
  readonly projectDirectory: string;
  readonly scratchDirectory: string;
  readonly skills: { readonly bundleHash: string; readonly directory: string };
  readonly host: { readonly snapshotId: string; readonly directory: string };
  readonly conversationPages: { readonly directory: string };
  readonly cwd?: string;
}

export type ConversationEnvironmentFactory = (options: ConversationEnvironmentOptions) => Promise<ExecutionEnv>;
