// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path';

/** Must match deploy/sandbox/VERSION (deploy/sandbox/build.sh refuses to build when they differ). */
export const DEFAULT_SANDBOX_IMAGE = 'aimo-sandbox:1.0.1';
export const DEFAULT_SANDBOX_NETWORK = 'aimo-sbx';
/** Fixed bridge interface name; deploy/sandbox/firewall.sh matches its rules on this interface only. */
export const DEFAULT_SANDBOX_BRIDGE = 'aimo-sbx0';
export const SANDBOX_UID = 10001;
export const SANDBOX_GID = 10001;

export interface ProjectSandboxConfig {
  /** false => every call throws SandboxUnavailableError. Default: AIMO_SANDBOX_ENABLED !== '0'. */
  enabled: boolean;
  /** Service data directory; project folders live at <dataDirectory>/projects/<projectId>. Default: AIMO_DATA_DIR. */
  dataDirectory: string;
  image: string;
  network: string;
  bridgeName: string;
  /** docker CLI executable. Default: AIMO_SANDBOX_DOCKER or 'docker'. */
  dockerBinary: string;
  cpus: string;
  memory: string;
  pidsLimit: number;
  tmpfsSize: string;
  /** Default exec timeout. */
  execTimeoutMs: number;
  /** Stop a container after this long without exec calls. */
  idleStopMs: number;
  /** Project folder data cap. */
  maxProjectBytes: number;
  /** Re-measure project folder usage after an exec at most this often (always when near/over the cap). */
  usageCheckIntervalMs: number;
  /** Bytes of stdout and of stderr retained per exec result (the tail is kept; onData still sees everything). */
  maxRetainedOutputBytes: number;
  /** How long ensure waits for the container's entrypoint to prepare /project/.venv. */
  startTimeoutMs: number;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, got '${raw}'`);
  return value;
}

/** Defaults derived from the environment; any field can be overridden by the caller. */
export function sandboxConfigFromEnv(overrides: Partial<ProjectSandboxConfig> = {}): ProjectSandboxConfig {
  const env = process.env;
  const base: ProjectSandboxConfig = {
    enabled: env.AIMO_SANDBOX_ENABLED !== '0' && env.AIMO_SANDBOX_ENABLED !== 'false',
    dataDirectory: resolve(env.AIMO_DATA_DIR ?? './.aimo-cloud'),
    image: env.AIMO_SANDBOX_IMAGE || DEFAULT_SANDBOX_IMAGE,
    network: env.AIMO_SANDBOX_NETWORK || DEFAULT_SANDBOX_NETWORK,
    bridgeName: env.AIMO_SANDBOX_BRIDGE || DEFAULT_SANDBOX_BRIDGE,
    dockerBinary: env.AIMO_SANDBOX_DOCKER || 'docker',
    cpus: env.AIMO_SANDBOX_CPUS || '2',
    memory: env.AIMO_SANDBOX_MEMORY || '4g',
    pidsLimit: envNumber('AIMO_SANDBOX_PIDS_LIMIT', 512),
    tmpfsSize: env.AIMO_SANDBOX_TMPFS_SIZE || '256m',
    execTimeoutMs: envNumber('AIMO_SANDBOX_EXEC_TIMEOUT_MS', 600_000),
    idleStopMs: envNumber('AIMO_SANDBOX_IDLE_STOP_MS', 30 * 60_000),
    maxProjectBytes: envNumber('AIMO_SANDBOX_MAX_PROJECT_BYTES', 10 * 1024 ** 3),
    usageCheckIntervalMs: envNumber('AIMO_SANDBOX_USAGE_CHECK_INTERVAL_MS', 15_000),
    maxRetainedOutputBytes: envNumber('AIMO_SANDBOX_MAX_RETAINED_OUTPUT_BYTES', 8 * 1024 ** 2),
    startTimeoutMs: envNumber('AIMO_SANDBOX_START_TIMEOUT_MS', 120_000),
  };
  return { ...base, ...overrides };
}
