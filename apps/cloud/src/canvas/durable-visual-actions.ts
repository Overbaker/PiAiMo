// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson, type CanvasTaskArea, type CanvasVisualAction, type CanvasVisualActionReceipt, type RunIntent, type RunLineage, type RunReceipt } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ConversationModelPort } from '../conversation-model-port.js';
import type { RunRecord } from '../records.js';
import type { AiMoSessionService } from '../sessions.js';
import { captureCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import { recordKey } from '../design-workflows/inputs.js';
import { digest, fail, id, now } from '../store.js';
import { taskPosition, absolutePosition } from './task-areas.js';
import { nextRowColumn } from './row-layout.js';

interface PreparedAction {
  areaId?: string;
  command?: CanvasVisualAction['command'];
  commandAreaRevision?: number;
  hash: string;
  conversationId: string;
  input: RunIntent;
  scopeRevision: number;
  ancestry?: Pick<RunLineage, 'sourceRunId' | 'sourceConversationId' | 'mode'>;
  position?: { x: number; y: number };
  forked?: boolean;
  receipt?: RunReceipt;
}
type Preparation = { scope: { revision: number }; source?: { run: RunRecord; placement: CanvasTaskArea['placements'][number] }; mode: RunLineage['mode']; position?: { x: number; y: number } };

export class DurableVisualActions {
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly service: AiMoSessionService, private readonly model: ConversationModelPort,
    private readonly read: (actor: Actor, areaId: string) => CanvasTaskArea,
    private readonly prepare: (actor: Actor, area: CanvasTaskArea, action: CanvasVisualAction) => Preparation) {}

  submit(actor: Actor, areaId: string, action: CanvasVisualAction): Promise<CanvasVisualActionReceipt> {
    const previous = this.pending.get(areaId) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(() => this.accept(actor, areaId, action));
    this.pending.set(areaId, result);
    void result.finally(() => { if (this.pending.get(areaId) === result) this.pending.delete(areaId); }).catch(() => {});
    return result;
  }

  private async accept(actor: Actor, areaId: string, action: CanvasVisualAction): Promise<CanvasVisualActionReceipt> {
    assertContract('CanvasVisualAction', action);
    this.model.authorize(actor, action.conversationId);
    const area = this.read(actor, areaId);
    const key = recordKey(areaId, actor.kind === 'user' ? actor.principalId : '', action.clientRequestId);
    const hash = digest(action);
    const old = this.service.store.get<{ hash: string; value: CanvasVisualActionReceipt }>('canvas_visual_action', key);
    if (old) {
      if (old.hash !== hash) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.');
      this.model.authorize(actor, old.value.receipt.conversationId);
      return structuredClone(old.value);
    }
    let prepared = this.service.store.get<PreparedAction>('canvas_durable_action', key);
    if (prepared && prepared.hash !== hash) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.');
    if (!prepared) prepared = this.service.store.transaction(() => {
      const { source, mode, position } = this.prepare(actor, area, action);
      if (action.command) {
        if (action.scope || !area.placements.length || area.placements.length > 149 || action.command.selectedPlacementIds.some(id => !area.placements.some(placement => placement.placementId === id))) fail(400, 'canvas_command_scope_invalid', 'validation', 'Choose existing cards in this canvas; canvas arrangement cannot change host scope.');
      }
      if (action.scope) this.service.updateWorkingSet(actor, action.conversationId, action.scope);
      const input = structuredClone(action.intent);
      if (!action.command) input.inputArtifactRefs = [...new Map([...input.inputArtifactRefs, ...area.adoptedRefs].map(ref => [canonicalJson(ref), ref])).values()];
      const value: PreparedAction = { hash, areaId, ...(action.command ? { command: structuredClone(action.command), commandAreaRevision: area.revision } : {}), conversationId: action.conversationId, input,
        scopeRevision: this.service.getWorkingSet(actor, action.conversationId).revision,
        ...(source ? { ancestry: { sourceRunId: source.run.run.runId, sourceConversationId: source.run.run.conversationId, mode }, position: position ?? taskPosition(area.placements, source.placement, mode) } : position ? { position } : {}) };
      this.service.store.admit();
      this.service.store.put('canvas_durable_action', key, value);
      return value;
    });
    const context = this.model.authorize(actor, action.conversationId);
    if (!prepared.receipt && this.service.getWorkingSet(actor, action.conversationId).revision !== prepared.scopeRevision) {
      fail(409, 'working_set_stale', 'conflict', 'Working scope changed before submission.');
    }
    const fence = captureCommitFence(context);
    const save = (write: () => void) => {
      const result = commitAfterAwait(fence, write);
      if (!result.ok) fail(result.error.code === 'unauthorized' ? 403 : 409, result.error.code, 'conflict', result.error.message);
    };
    if (prepared.ancestry?.mode === 'fork' && !prepared.forked) {
      const fork = await this.model.fork(actor, action.conversationId, area.title);
      prepared = { ...prepared, conversationId: fork.conversationId, forked: true };
      save(() => this.service.store.put('canvas_durable_action', key, prepared));
    }
    if (!prepared.receipt) {
      // A direct, authenticated lookup for the bounded canvas planner; the source record remains authoritative.
      save(() => this.service.store.put('canvas_durable_action_lookup', recordKey(actor.kind === 'user' ? actor.principalId : '', prepared!.conversationId, action.clientRequestId), { areaId, sourceKey: key }));
      const receipt = await this.model.submit(actor, prepared.conversationId, prepared.input);
      prepared = { ...prepared, receipt };
      save(() => this.service.store.put('canvas_durable_action', key, prepared));
    }
    const receipt = prepared.receipt!;
    this.model.authorize(actor, receipt.conversationId);
    let accepted!: CanvasVisualActionReceipt;
    save(() => this.service.store.transaction(() => {
      const current = this.read(actor, areaId);
      const replay = this.service.store.get<{ hash: string; value: CanvasVisualActionReceipt }>('canvas_visual_action', key);
      if (replay) { accepted = replay.value; return; }
      const { taskInput: _consumed, ...draft } = current.draft;
      const next: CanvasTaskArea = { ...current, draft: action.command ? current.draft : current.revision === action.expectedAreaRevision ? draft : current.draft,
        revision: current.revision + 1, discussionRefs: [...new Set([...current.discussionRefs, receipt.conversationId])],
        runRefs: [...new Set([...current.runRefs, receipt.runId])], updatedAt: now() };
      if (!next.placements.some(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === receipt.runId)) {
        const right = nextRowColumn(next.placements.map(placement => ({ ...absolutePosition(next.placements, placement), width: placement.width, height: placement.height })));
        next.placements.push({ placementId: id(), resourceRef: { kind: 'task', resourceId: receipt.runId },
          position: prepared.position ?? { x: right, y: 0 }, width: 340, height: 250, collapsed: false, locked: false });
      }
      assertContract('CanvasTaskArea', next);
      accepted = { area: next, receipt };
      this.service.store.put('canvas_task_area', areaId, next);
      this.service.store.put('canvas_visual_action', key, { hash, value: accepted });
    }));
    return structuredClone(accepted);
  }
}
