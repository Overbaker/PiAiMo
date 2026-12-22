// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Absolute path of the project folder inside every project sandbox. */
export const SANDBOX_PROJECT_ROOT = '/project';
/**
 * Image binaries for commands the service itself runs in a sandbox. PATH starts with the agent-writable
 * /project/.venv/bin, so service commands never resolve through it (the openspec launcher's `env node` would).
 */
export const SANDBOX_NODE = '/usr/local/bin/node';
export const SANDBOX_OPENSPEC = [SANDBOX_NODE, '/usr/local/lib/node_modules/@fission-ai/openspec/bin/openspec.js'] as const;

export interface SandboxExecOptions {
  /** Bytes written to the command's stdin, then closed. */
  stdin?: Buffer | string | AsyncIterable<Uint8Array>;
  /** Kill the command after this many milliseconds (default 600000). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Streams stdout and stderr as they arrive. */
  onData?: (chunk: Buffer) => void;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
}

export interface SandboxExecResult {
  /** null when the command was killed (timeout, abort or sandbox stop). */
  exitCode: number | null;
  stdout: Buffer;
  stderr: Buffer;
  timedOut: boolean;
}

/**
 * One isolated container per project. Every agent file and command operation of a project runs through here:
 * only the project folder is mounted (at SANDBOX_PROJECT_ROOT), as an unprivileged user, without host credentials.
 */
export interface ProjectSandbox {
  /** Host path of the project folder; used only by the service for backup and lifecycle, never handed to agents. */
  projectDirectory(projectId: string): string;
  /** Creates the project folder if missing and starts the project's container if it is not running. */
  ensure(projectId: string): Promise<void>;
  /** Runs argv inside the project's container with cwd SANDBOX_PROJECT_ROOT; calls ensure first. No shell unless argv invokes one. */
  exec(projectId: string, argv: string[], options?: SandboxExecOptions): Promise<SandboxExecResult>;
  /** Stops the container; the project folder is kept. */
  stop(projectId: string): Promise<void>;
  /** Removes the container (project deletion). The project folder is handled by the caller. */
  remove(projectId: string): Promise<void>;
}
