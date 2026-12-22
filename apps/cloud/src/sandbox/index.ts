// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ProjectSandbox } from './contract.js';
import { sandboxConfigFromEnv } from './config.js';
import type { ProjectSandboxConfig } from './config.js';
import { DockerProjectSandbox } from './docker.js';

export * from './contract.js';
export * from './errors.js';
export { DEFAULT_SANDBOX_IMAGE, DEFAULT_SANDBOX_NETWORK, DEFAULT_SANDBOX_BRIDGE, SANDBOX_UID, SANDBOX_GID, sandboxConfigFromEnv } from './config.js';
export type { ProjectSandboxConfig } from './config.js';
export { DockerProjectSandbox, sandboxContainerName, sandboxProjectKey } from './docker.js';

/**
 * Creates the project sandbox manager. Unset fields come from the environment (see sandboxConfigFromEnv:
 * AIMO_DATA_DIR, AIMO_SANDBOX_ENABLED, AIMO_SANDBOX_IMAGE, AIMO_SANDBOX_NETWORK, ...). When sandboxing is disabled or
 * docker is unusable, ensure/exec/stop/remove reject with SandboxUnavailableError; nothing ever runs on the host.
 */
export function createProjectSandbox(config: Partial<ProjectSandboxConfig> = {}): ProjectSandbox {
  return new DockerProjectSandbox(sandboxConfigFromEnv(config));
}
