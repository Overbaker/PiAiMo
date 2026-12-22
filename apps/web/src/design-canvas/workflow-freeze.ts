// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowFreezeText } from './workflow-freeze.text.js';
import type { ConversationWorkingSet, DesignBindingSnapshot, DesignWorkflowSnapshot, DesignWorkflowView, RouteOperation } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import { roleBlocker, roleCandidates, type LaunchPlan } from './workflow-launch-model.js';

/**
 * The two domain steps both "freeze and run" and "rerun with the edited definition" take before the service can
 * accept a run: freeze an immutable snapshot (of the saved draft or of one published version) and freeze the
 * document bindings of that snapshot in the area's discussion. Each keeps one request identity per content
 * (draft revision / version, and snapshot + working-set revision + selections), so a repeated freeze or bind is
 * a replay rather than a second record. Neither dispatches anything.
 */
type Api = { request<T>(operationId: RouteOperation, options?: { params?: Record<string, string>; body?: unknown }): Promise<T> };

export async function freezeDefinition(api: Api, ids: Map<string, string>, workflowId: string, view: Pick<DesignWorkflowView, 'draft'>, version?: number): Promise<DesignWorkflowSnapshot> {
  const revision = view.draft.revision, idKey = JSON.stringify(version === undefined ? [workflowId, revision] : [workflowId, 'version', version]);
  const request = async (): Promise<DesignWorkflowSnapshot> => {
    let clientRequestId = ids.get(idKey);
    if (!clientRequestId) { clientRequestId = crypto.randomUUID(); ids.set(idKey, clientRequestId); }
    return version === undefined
      ? api.request<DesignWorkflowSnapshot>('freezeDesignWorkflow', { params: { id: workflowId }, body: { expectedRevision: revision, clientRequestId } })
      : api.request<DesignWorkflowSnapshot>('freezeDesignWorkflowVersion', { params: { id: workflowId, version: String(version) }, body: { clientRequestId } });
  };
  try { return await request(); }
  catch (error) {
    // An identity the service already used for other content: take a fresh one once.
    if (!(error instanceof ApiFailure) || error.detail.code !== 'workflow_request_conflict') throw error;
    ids.delete(idKey); return request();
  }
}

export interface BindRequest {
  snapshot: Pick<DesignWorkflowSnapshot, 'snapshotId'>; plan: Pick<LaunchPlan, 'roles'>; conversationId: string;
  /** Chosen working-set entry per role key; a role with one candidate needs no choice. */
  selections: Record<string, string>;
  /** Called with every working set read, so the canvas shows the scope the binding used. */
  accept?(scope: ConversationWorkingSet): void;
}

/** Binds every document role of the snapshot to one authorized document; a working set that moved is re-read once. */
export async function freezeBindings(api: Api, ids: Map<string, string>, input: BindRequest): Promise<DesignBindingSnapshot> {
  const bind = async (): Promise<DesignBindingSnapshot> => {
    const scope = await api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: input.conversationId } });
    input.accept?.(scope);
    const selections = input.plan.roles.map(role => {
      const candidates = roleCandidates(role.role, scope), chosen = candidates.find(entry => entry.entryId === input.selections[role.key]) ?? (candidates.length === 1 ? candidates[0] : undefined);
      const blocker = roleBlocker(role, candidates, chosen?.entryId); if (blocker || !chosen) throw new Error(blocker ?? workflowFreezeText.chooseDocument(role.role.title));
      return { instancePath: role.scopePath, roleId: role.role.roleId, entryId: chosen.entryId };
    });
    const identity = canonicalJson([input.snapshot.snapshotId, input.conversationId, scope.revision, selections]);
    let clientRequestId = ids.get(identity);
    if (!clientRequestId) { clientRequestId = crypto.randomUUID(); ids.set(identity, clientRequestId); }
    return api.request<DesignBindingSnapshot>('freezeDesignWorkflowBindings', { params: { id: input.snapshot.snapshotId }, body: { conversationId: input.conversationId, expectedWorkingSetRevision: scope.revision, selections, clientRequestId } });
  };
  try { return await bind(); }
  catch (error) {
    // The working set moved between reading and binding: bind once more against the current one.
    if (!(error instanceof ApiFailure) || error.detail.code !== 'working_set_stale') throw error;
    return bind();
  }
}
