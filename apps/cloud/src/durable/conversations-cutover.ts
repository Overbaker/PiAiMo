// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { captureCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import { success } from '../host/conversation-gate.js';
import { unwrapHost } from './conversations.js';
import type { Actor } from '../auth.js';
import type { ConversationRecord, RunRecord } from '../records.js';
import { fail, id, now } from '../store.js';
import type { DurableConversations } from './conversations.js';
import type { CutoverPorts } from './ports.js';
import type { BarrierPlan } from '@aimo/contracts';

type PersistedBarrierPlan = Omit<BarrierPlan, 'dryRun'>;

export class RuntimeCutover {
  #running = new Set<string>();
  constructor(readonly conversations: DurableConversations, readonly ports: CutoverPorts) {
    conversations.service.store.db.exec('CREATE TABLE IF NOT EXISTS durable_cutover(project_id TEXT PRIMARY KEY, plan_json TEXT NOT NULL)');
  }

  async run(actor: Actor, projectId: string, options: { dryRun?: boolean } = {}): Promise<BarrierPlan> {
    const { service, authorization, settings, metadata } = this.conversations;
    const projectContext = authorization.project(actor, projectId, true);
    const projectFence = captureCommitFence(projectContext, {
      authorize: () => { authorization.project(actor, projectId, true); return success(undefined); },
      commitState: () => success({ context: authorization.project(actor, projectId, true),
        scope: { revision: 0, entries: [] }, frozen: false, epoch: 0, locked: false }),
    });
    const prior = service.store.db.prepare('SELECT plan_json FROM durable_cutover WHERE project_id=?').get(projectId);
    const active = prior ? JSON.parse(String(prior.plan_json)) as PersistedBarrierPlan : undefined;
    if (active?.status === 'complete' && settings.read(projectId).defaultRuntime === 'durable-1') return { ...active, dryRun: options.dryRun ?? false };
    const records = service.store.all<ConversationRecord>('conversation').filter(record => record.summary.projectId === projectId);
    const conversationIds = records.filter(record => !metadata.read(record.summary.conversationId).frozen).map(record => record.summary.conversationId);
    const runIds = service.store.all<RunRecord>('run').filter(record => conversationIds.includes(record.run.conversationId)
      && metadata.read(record.run.conversationId).runtime === 'legacy-0.85' && record.run.phase !== 'terminal').map(record => record.run.runId);
    const plan: PersistedBarrierPlan = active?.status === 'draining' ? active : { projectId, barrierId: id(), conversationIds, runIds,
      abortedRunIds: [], closedConversationIds: [], status: 'draining', startedAt: now() };
    if (options.dryRun) return { ...plan, dryRun: true };
    this.conversations.requirePorts();
    if (this.#running.has(projectId)) fail(409, 'cutover_busy', 'conflict', 'Project cutover is already running.');
    this.#running.add(projectId);
    const save = () => service.store.db.prepare('INSERT INTO durable_cutover(project_id,plan_json) VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET plan_json=excluded.plan_json').run(projectId, JSON.stringify(plan));
    try {
      service.store.transaction(() => { service.store.admit(); settings.setRuntime(projectId, settings.read(projectId).defaultRuntime, 'draining'); save(); });
      for (const runId of plan.runIds) {
        if (plan.abortedRunIds.includes(runId)) continue;
        authorization.project(actor, projectId, true);
        await this.ports.abortLegacyRun(runId, 'runtime cutover');
        unwrapHost(commitAfterAwait(projectFence, () => { plan.abortedRunIds.push(runId); save(); }));
      }
      for (const conversationId of plan.conversationIds) {
        if (plan.closedConversationIds.includes(conversationId)) continue;
        authorization.project(actor, projectId, true);
        if (metadata.read(conversationId).runtime === 'legacy-0.85') await this.ports.closeLegacyQuestions(conversationId, 'frozen');
        unwrapHost(commitAfterAwait(projectFence, () => { plan.closedConversationIds.push(conversationId); save(); }));
      }
      await Promise.all(plan.conversationIds.map(conversationId => this.conversations.exclusive(conversationId, async () => {
        const context = this.conversations.authorize(actor, conversationId, false, true);
        const fence = captureCommitFence(context);
        authorization.project(actor, projectId, true);
        if (metadata.read(conversationId).runtime === 'durable-1') {
          await this.conversations.requirePorts().runtimeStart.stop(context, this.conversations.durableId(conversationId));
          authorization.project(actor, projectId, true);
        }
        unwrapHost(commitAfterAwait(fence, () => service.store.transaction(() => { metadata.freeze(conversationId); })));
      })));
      unwrapHost(commitAfterAwait(projectFence, () => service.store.transaction(() => {
        service.store.admit();
        settings.setRuntime(projectId, 'durable-1');
        plan.status = 'complete'; save();
      })));
      return { ...plan, dryRun: false };
    } finally { this.#running.delete(projectId); }
  }

  rollback(actor: Actor, projectId: string): void {
    this.conversations.authorization.project(actor, projectId, true);
    if (this.#running.has(projectId)) fail(409, 'cutover_busy', 'conflict', 'Project cutover is already running.');
    this.conversations.service.store.transaction(() => {
      this.conversations.service.store.admit();
      this.conversations.settings.setRuntime(projectId, 'legacy-0.85');
      this.conversations.service.store.db.prepare('DELETE FROM durable_cutover WHERE project_id=?').run(projectId);
    });
  }
}
