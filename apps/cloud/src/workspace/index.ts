// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Skill, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { SANDBOX_OPENSPEC, SANDBOX_PROJECT_ROOT, type ProjectSandbox, type SandboxExecResult } from '../sandbox/contract.js';
import { DESIGN_CONVENTIONS_MARKER, designConventionsConfig } from './config.js';
import { projectSkills } from './skills.js';
import { sandboxOperations, sandboxToolDefinitions } from './tools.js';

/**
 * What a Pi session (parent or worker) of one project receives when the project workspace is enabled
 * (aimo-ai-native-workstudio 3.1-3.3): Pi's read/write/edit/bash on the project sandbox, the project's own
 * `.pi/skills`, and the container path as its working directory.
 */
export interface ProjectWorkspaceSession {
  cwd: string;
  tools: ToolDefinition[];
  skills: Skill[];
  /** Appended to the system prompt: where these tools run and what the project folder is. */
  guidance: string;
  /** UTF-8 text of a sandbox file, so code written once with write/edit is saved by path instead of re-emitted. */
  readText?(path: string): Promise<string>;
}

export const workspaceGuidance = `\nProject workspace: the tools read, write, edit and bash run inside this project's isolated sandbox, whose working directory ${SANDBOX_PROJECT_ROOT} is the project folder. They are fully available there (files, Python in ${SANDBOX_PROJECT_ROOT}/.venv with pip install on demand, public downloads, the openspec CLI) and never reach Rhino, Grasshopper, connectors or AiMo service paths; any rule against shell or filesystem commands applies to those host and service paths, not to this sandbox. Host effects still go only through the AiMo execution tools and the working set. The project folder is the single source of truth for the design brief, directions and decisions; ${SANDBOX_PROJECT_ROOT}/openspec/config.yaml carries the OpenSpec conventions. OpenSpec skills are available when the person asks for planning, proposals or specs, or when the work spans several sessions; ordinary modeling and host tasks do not write OpenSpec artifacts.\n`;

/**
 * 3.4 feature switch. AIMO_PROJECT_WORKSPACE=0/false/off disables it (exactly the behaviour before this change:
 * no built-in tools, no project skills, no project folders); =1/true/on enables it; unset enables it when a
 * sandbox is configured.
 */
export function projectWorkspaceEnabled(env: NodeJS.ProcessEnv, sandboxConfigured: boolean): boolean {
  const value = env.AIMO_PROJECT_WORKSPACE?.trim().toLowerCase();
  if (value === undefined || value === '') return sandboxConfigured;
  if (['0', 'false', 'off', 'no'].includes(value)) return false;
  if (['1', 'true', 'on', 'yes'].includes(value)) return true;
  throw new Error('AIMO_PROJECT_WORKSPACE must be 1 or 0.');
}

const INIT_TIMEOUT_MS = 180_000;
function checked(result: SandboxExecResult, what: string): SandboxExecResult {
  if (result.exitCode === 0) return result;
  const detail = (result.stderr.toString('utf8') || result.stdout.toString('utf8')).trim().slice(-1000);
  throw new Error(`${what} failed${result.timedOut ? ' (timed out)' : ''}${detail ? ': ' + detail : ''}`);
}

/**
 * 2.1/2.2: create the project folder (through `sandbox.ensure`) and initialise it once with the official OpenSpec
 * Pi setup, then write the AiMo design conventions. Idempotent: a folder whose `openspec/config.yaml` carries the
 * conventions marker is left untouched; a folder that was initialised but not yet configured only gets the config.
 * Everything runs inside the sandbox; the host filesystem is never written here.
 */
export async function initializeProjectFolder(sandbox: ProjectSandbox, projectId: string): Promise<void> {
  await sandbox.ensure(projectId);
  const probe = checked(await sandbox.exec(projectId, ['sh', '-c', 'if [ ! -f openspec/config.yaml ]; then echo empty; elif grep -qF -- "$1" openspec/config.yaml; then echo configured; else echo initialized; fi', '_', DESIGN_CONVENTIONS_MARKER], { timeoutMs: 60_000 }), 'Project folder inspection');
  const state = probe.stdout.toString('utf8').trim();
  if (state === 'configured') return;
  if (state === 'empty') checked(await sandbox.exec(projectId, ['/usr/bin/env', 'DO_NOT_TRACK=1', ...SANDBOX_OPENSPEC, 'init', '--tools', 'pi', '--language', 'zh', '--no-animation', '.'], { timeoutMs: INIT_TIMEOUT_MS }), 'openspec init');
  // Written to a sibling file and renamed, so an interrupted write never leaves a half configuration behind.
  checked(await sandbox.exec(projectId, ['sh', '-c', 'mkdir -p openspec && cat > openspec/.config.yaml.aimo && mv -f openspec/.config.yaml.aimo openspec/config.yaml'], { stdin: designConventionsConfig, timeoutMs: 60_000 }), 'Writing openspec/config.yaml');
}

/** One per service: owns the project sandbox and prepares each project's folder at most once per process. */
export class ProjectWorkspace {
  private readonly prepared = new Map<string, Promise<void>>();
  constructor(readonly sandbox: ProjectSandbox) {}
  /** Concurrent callers share one initialisation; a failure is forgotten so the next run retries it. */
  prepare(projectId: string): Promise<void> {
    let pending = this.prepared.get(projectId);
    if (!pending) {
      pending = initializeProjectFolder(this.sandbox, projectId);
      this.prepared.set(projectId, pending);
      pending.catch(() => { if (this.prepared.get(projectId) === pending) this.prepared.delete(projectId); });
    }
    return pending;
  }
  /** Prepares the folder, then builds the tools and lists the project skills for one Pi session. */
  async session(projectId: string): Promise<ProjectWorkspaceSession> {
    await this.prepare(projectId);
    const sdk = await import('@earendil-works/pi-coding-agent');
    const { read } = sandboxOperations(this.sandbox, projectId);
    return { cwd: SANDBOX_PROJECT_ROOT, tools: sandboxToolDefinitions(sdk, this.sandbox, projectId), skills: await projectSkills(sdk, this.sandbox, projectId), guidance: workspaceGuidance,
      readText: async path => (await read.readFile(path)).toString('utf8') };
  }
}
