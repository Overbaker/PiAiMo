// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Base class for sandbox failures that are not the command's own exit status. */
export class SandboxError extends Error {
  constructor(readonly code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Sandboxing is disabled or docker/the image/the network is unusable. Commands are never run on the host instead. */
export class SandboxUnavailableError extends SandboxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('sandbox_unavailable', message, options);
  }
}

/** The project folder is over its data cap; exec is refused until usage drops below it. */
export class SandboxQuotaExceededError extends SandboxError {
  constructor(readonly usedBytes: number, readonly limitBytes: number) {
    super('sandbox_quota_exceeded',
      `Project folder uses ${formatBytes(usedBytes)}, over its ${formatBytes(limitBytes)} limit. Commands are refused until files are removed from the project folder.`);
  }
}

/** A command cannot report success without a complete fresh quota measurement. */
export class SandboxQuotaMeasurementError extends SandboxError {
  constructor(options?: { cause?: unknown }) {
    super('quota_measurement_failed', 'Could not measure the complete project size after the command; its success is unconfirmed. Check sandbox storage and reconcile the command result before retrying.', options);
  }
}

/** projectId is not usable as a folder name. */
export class SandboxInvalidProjectError extends SandboxError {
  constructor(projectId: string) {
    super('sandbox_invalid_project', `Invalid project id for sandbox: ${JSON.stringify(projectId.slice(0, 80))}`);
  }
}

/** A docker command needed for the container lifecycle failed. */
export class SandboxDockerError extends SandboxError {
  constructor(readonly args: readonly string[], readonly exitCode: number | null, readonly stderr: string) {
    super('sandbox_docker_failed', `docker ${args.slice(0, 2).join(' ')} failed (exit ${exitCode}): ${stderr.trim().slice(0, 500)}`);
  }
}

export function formatBytes(bytes: number): string {
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${gib.toFixed(2)} GiB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}
