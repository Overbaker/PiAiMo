// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { actionErrorCopy } from './error-copy.js';
import { projectRuntimeStateText } from './project-runtime-state.text.js';
import type { BarrierPlan, ConversationRuntime, Project } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../api.js';

export interface ProjectRuntimeState {
  defaultRuntime?: ConversationRuntime;
  canManageRuntime: boolean;
  busy: boolean;
  plan?: BarrierPlan;
  error?: string;
}

export class ProjectRuntimeController {
  private state: ProjectRuntimeState = { canManageRuntime: false, busy: false };
  private readonly listeners = new Set<() => void>();
  private readonly principalId: string | undefined;
  private disposed = false;

  constructor(readonly api: ApiClient, readonly projectId: string, readonly changed: () => Promise<void>) {
    this.principalId = api.session?.principal.principalId;
  }

  snapshot = (): ProjectRuntimeState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  dispose(): void { this.disposed = true; this.listeners.clear(); }
  accept(project: Project): void {
    if (project.projectId !== this.projectId || this.state.busy || !this.current()) return;
    this.publish({ defaultRuntime: project.defaultRuntime ?? 'legacy-0.85', canManageRuntime: project.canManageRuntime === true });
  }

  async refresh(): Promise<void> {
    await this.perform(async () => {
      const project = await this.api.request<Project>('getProject', { params: { id: this.projectId } });
      if (this.current()) this.publish({ defaultRuntime: project.defaultRuntime ?? 'legacy-0.85', canManageRuntime: project.canManageRuntime === true, plan: undefined });
    });
  }

  async preview(): Promise<void> {
    if (!this.state.canManageRuntime) return;
    await this.perform(async () => {
      this.publish({ plan: undefined });
      const plan = await this.api.request<BarrierPlan>('cutoverProjectRuntime', { params: { projectId: this.projectId }, body: { dryRun: true } });
      if (plan.projectId !== this.projectId || !plan.dryRun) throw new Error(projectRuntimeStateText.previewMismatch);
      if (this.current()) this.publish({ plan });
    });
  }

  async confirm(): Promise<void> {
    if (!this.state.canManageRuntime || !this.state.plan?.dryRun) return;
    await this.perform(async () => {
      this.publish({ plan: undefined });
      const plan = await this.api.request<BarrierPlan>('cutoverProjectRuntime', { params: { projectId: this.projectId }, body: { dryRun: false } });
      if (plan.projectId !== this.projectId || plan.dryRun || plan.status !== 'complete') throw new Error(projectRuntimeStateText.switchIncomplete);
      if (!this.current()) return;
      this.publish({ defaultRuntime: 'durable-1' });
      await this.changed();
    });
  }

  async rollback(): Promise<void> {}

  private current(): boolean { return !this.disposed && this.principalId !== undefined && this.api.session?.principal.principalId === this.principalId; }
  private publish(patch: Partial<ProjectRuntimeState>): void { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  private async perform(work: () => Promise<void>): Promise<void> {
    if (this.state.busy || !this.current()) return;
    this.publish({ busy: true, error: undefined });
    try { await work(); }
    catch (error) { if (this.current()) this.publish({ error: error instanceof ApiFailure ? actionErrorCopy(error).line : error instanceof Error ? error.message : projectRuntimeStateText.operationFailed }); }
    finally { if (this.current()) this.publish({ busy: false }); }
  }
}
