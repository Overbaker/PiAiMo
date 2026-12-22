// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson, groupMemberBlockers, type Artifact, type ArtifactRef, type CanvasPlacement, type CanvasTaskArea, type CanvasTaskAreaUpdate, type Message } from '@aimo/contracts';
import type { AgentAuthor } from '../canvas-agent-actions.js';
import { approvalModeOf } from '../approval-mode.js';
import { recordKey } from '../design-workflows/inputs.js';
import type { RunRecord } from '../records.js';
import { publishRowMessage } from '../row-messages.js';
import type { AiMoSessionService } from '../sessions.js';
import { digest, fail, now, type Store } from '../store.js';
import { arrangementArea, groupRowPlacements, placementArtifact } from './row-arrangement.js';
import { nextRowColumn } from './row-layout.js';
import { absolutePosition, CanvasTaskAreas } from './task-areas.js';

type Point = { x: number; y: number };
type Side = 'right' | 'below' | 'left' | 'above';
type Location = { position?: Point; relativeTo?: string; side?: Side; gap?: number };
export type CanvasEditOperation =
  | { op: 'group' | 'rename_group'; targets: string[]; title: string }
  | { op: 'ungroup' | 'fold' | 'unfold' | 'remove'; targets: string[] }
  | ({ op: 'move'; targets: string[] } & Location)
  | ({ op: 'place'; artifactRef: ArtifactRef } & Location);
export interface CanvasEditRequest { action: 'list' | 'edit'; operations?: CanvasEditOperation[]; reason?: string }
export interface PlacementChange { placementId: string; index: number; before?: CanvasPlacement; after?: CanvasPlacement }
export interface CanvasEditPatch { changes: PlacementChange[] }
export interface CanvasEditMessage {
  status: 'suggested' | 'applied'; author: AgentAuthor; reason: string; areaId: string; areaRevision: number;
  operations: CanvasEditOperation[]; patch: CanvasEditPatch; protected: Array<{ placementId: string; why: string }>;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, fields: string[]): boolean => Object.keys(value).every(key => fields.includes(key));
const text = (value: unknown, max: number): value is string => typeof value === 'string' && !!value.trim() && Array.from(value).length <= max;
function invalid(message: string): never { return fail(400, 'canvas_edit_invalid', 'validation', message); }

/** The server validates again: tools can be called without the extension's JSON schema. */
export function validateCanvasEdit(raw: unknown): CanvasEditRequest {
  if (!object(raw) || !only(raw, ['action', 'operations', 'reason'])) invalid('Use action, operations and reason only; the run determines the area.');
  const action = raw.action ?? (raw.operations === undefined ? 'list' : 'edit');
  if (action !== 'list' && action !== 'edit' || raw.reason !== undefined && !text(raw.reason, 80)) invalid('Use list or edit and a reason of at most 80 characters.');
  if (action === 'list') {
    if (raw.operations !== undefined) invalid('list does not accept operations.');
    return { action };
  }
  if (!Array.isArray(raw.operations) || !raw.operations.length || raw.operations.length > 20) invalid('Supply 1–20 operations.');
  for (const operation of raw.operations) {
    if (!object(operation)) invalid('Each operation must be an object.');
    const op = operation.op;
    const location = op === 'move' || op === 'place';
    const fields = ['op', ...(op === 'place' ? ['artifactRef'] : ['targets']), ...(op === 'group' || op === 'rename_group' ? ['title'] : []), ...(location ? ['position', 'relativeTo', 'side', 'gap'] : [])];
    if (!['group', 'ungroup', 'rename_group', 'fold', 'unfold', 'place', 'remove', 'move'].includes(String(op)) || !only(operation, fields)) invalid('Unsupported operation or fields.');
    if (op === 'place') assertContract('ArtifactRef', operation.artifactRef);
    else if (!Array.isArray(operation.targets) || !operation.targets.length || operation.targets.length > 150 || !operation.targets.every(id => text(id, 160)) || new Set(operation.targets).size !== operation.targets.length) invalid('Supply unique placement ids in targets (at most 150).');
    if ((op === 'group' || op === 'rename_group') && !text(operation.title, 160)) invalid('Supply a group title of 1–160 characters.');
    if (op === 'group' && (operation.targets as string[]).length < 2) invalid('A group needs at least two members.');
    if (location) {
      if (operation.position !== undefined && (!object(operation.position) || !only(operation.position, ['x', 'y']) || ![operation.position.x, operation.position.y].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 10_000_000))) invalid('Use finite canvas coordinates within ±10000000.');
      if (operation.relativeTo !== undefined && (!text(operation.relativeTo, 160) || !['right', 'below', 'left', 'above'].includes(String(operation.side)))) invalid('relativeTo needs a placement id and side: right, below, left or above.');
      if (operation.position !== undefined && operation.relativeTo !== undefined || operation.side !== undefined && operation.relativeTo === undefined || operation.gap !== undefined && (operation.relativeTo === undefined || typeof operation.gap !== 'number' || !Number.isFinite(operation.gap) || operation.gap < 0 || operation.gap > 10_000)) invalid('Use either position or relativeTo, with an optional gap of 0–10000.');
      if (op === 'move' && operation.position === undefined && operation.relativeTo === undefined) invalid('move needs position or relativeTo.');
    }
  }
  return { action, operations: structuredClone(raw.operations) as CanvasEditOperation[], reason: raw.reason as string | undefined };
}

/** Persisted human edits remain protective after undo; browser-only positions cannot be inferred here. */
export function protectedIds(area: CanvasTaskArea, store: Store): Map<string, string> {
  const ids = new Map<string, string>();
  for (const edit of store.all<{ areaId: string; author: { kind: string }; placementIds: string[] }>('canvas_area_edit')) {
    if (edit.areaId === area.areaId && edit.author.kind === 'human') for (const id of edit.placementIds) ids.set(id, 'human_edit');
  }
  for (const p of area.placements) {
    if (p.locked) ids.set(p.placementId, 'locked');
    else if (p.sizing === 'manual') ids.set(p.placementId, 'manual_size');
    else if (p.resourceRef.kind === 'group' && !p.placementId.startsWith('group:')) ids.set(p.placementId, 'human_group');
  }
  return ids;
}

function nameOf(area: CanvasTaskArea, store: Store, placement: CanvasPlacement): string {
  const ref = placement.resourceRef, artifact = placementArtifact(store, placement);
  if (artifact) return store.get<Artifact>('artifact', `${artifact.artifactId}:${artifact.version}`)?.name ?? ref.resourceId;
  if (ref.kind === 'task') return store.get<RunRecord>('run', ref.resourceId)?.run.frozenInput.intent ?? ref.resourceId;
  const resource = store.get<{ name?: string; title?: string }>('design_resource', ref.resourceId);
  return ref.label ?? resource?.name ?? resource?.title ?? ref.resourceId;
}

function turnOf(area: CanvasTaskArea, store: Store, p: CanvasPlacement): number | undefined {
  const ref = placementArtifact(store, p);
  const runId = p.resourceRef.kind === 'task' ? p.resourceRef.resourceId : ref ? store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`)?.sourceRunId : undefined;
  const index = runId ? area.runRefs.indexOf(runId) : -1;
  return index < 0 ? undefined : index + 1;
}

function named(area: CanvasTaskArea, store: Store, p: CanvasPlacement, intent: string): boolean {
  const name = nameOf(area, store, p);
  if (p.resourceRef.kind !== 'task' && Array.from(name).length >= 2 && intent.includes(name)) return true;
  const turn = turnOf(area, store, p);
  return turn !== undefined && (intent.includes(`第${turn}轮`) || new RegExp(`\\b(?:turn|round) ${turn}(?!\\d)`).test(intent));
}

const actorOf = (record: RunRecord) => ({ kind: 'user' as const, principalId: record.principalId, sessionId: '', csrfToken: '' });
const descendants = (placements: CanvasPlacement[], ids: Set<string>): Set<string> => {
  for (let grew = true; grew;) {
    grew = false;
    for (const p of placements) if (p.parentPlacementId && ids.has(p.parentPlacementId) && !ids.has(p.placementId)) { ids.add(p.placementId); grew = true; }
  }
  return ids;
};

/** Pure placement translation. No draft, resource, artifact or host writes. */
export function translate(area: CanvasTaskArea, operations: CanvasEditOperation[], runId: string, callId: string): { update: CanvasTaskAreaUpdate; patch: CanvasEditPatch; touched: Set<string> } {
  let placements = structuredClone(area.placements);
  const touched = new Set<string>();
  const target = (id: string): CanvasPlacement => placements.find(p => p.placementId === id) ?? fail(400, 'target_unknown', 'validation', `target_unknown: ${id}`);
  const locate = (p: CanvasPlacement, location: Location): Point => {
    if (location.position) return { ...location.position };
    if (!location.relativeTo) return { x: nextRowColumn(placements.map(p => ({ ...absolutePosition(placements, p), width: p.width, height: p.height }))), y: 0 };
    const other = target(location.relativeTo);
    if (descendants(placements, new Set([p.placementId])).has(other.placementId)) invalid('Relative target cannot be the moved card or its descendant.');
    const at = absolutePosition(placements, other), gap = location.gap ?? 30;
    const absolute = location.side === 'right' ? { x: at.x + other.width + gap, y: at.y }
      : location.side === 'below' ? { x: at.x, y: at.y + other.height + gap }
      : location.side === 'left' ? { x: at.x - p.width - gap, y: at.y } : { x: at.x, y: at.y - p.height - gap };
    const parent = p.parentPlacementId ? absolutePosition(placements, target(p.parentPlacementId)) : { x: 0, y: 0 };
    return { x: absolute.x - parent.x, y: absolute.y - parent.y };
  };
  for (const [index, operation] of operations.entries()) {
    const members = operation.op === 'place' ? [] : operation.targets.map(target);
    for (const p of members) {
      touched.add(p.placementId);
      // Changing membership or a container also touches the arrangement it contains/belongs to.
      if (p.parentPlacementId) touched.add(p.parentPlacementId);
      if (operation.op !== 'rename_group') for (const id of descendants(placements, new Set([p.placementId]))) touched.add(id);
    }
    if (operation.op === 'group') {
      const parent = members[0]!.parentPlacementId;
      if (groupMemberBlockers(members).length) invalid('Group members must be unlocked and in the same container.');
      const groupId = `group:${digest([runId, callId, index]).slice(7, 47)}`;
      if (placements.some(p => p.placementId === groupId)) invalid('Group id already exists.');
      const group = groupRowPlacements(placements, members, operation.title.trim(), groupId);
      if (parent) group.parentPlacementId = parent;
    } else if (operation.op === 'ungroup') {
      for (const group of members) {
        if (group.resourceRef.kind !== 'group') invalid('ungroup requires group placements.');
        for (const p of placements) if (p.parentPlacementId === group.placementId) {
          p.position = { x: p.position.x + group.position.x, y: p.position.y + group.position.y };
          if (group.parentPlacementId) p.parentPlacementId = group.parentPlacementId; else delete p.parentPlacementId;
        }
        placements = placements.filter(p => p.placementId !== group.placementId);
      }
    } else if (operation.op === 'rename_group') {
      for (const p of members) {
        if (p.resourceRef.kind !== 'group') invalid('rename_group requires group placements.');
        p.resourceRef.label = operation.title.trim();
      }
    } else if (operation.op === 'fold' || operation.op === 'unfold') {
      for (const p of members) {
        if (p.resourceRef.kind !== 'task' && p.resourceRef.kind !== 'group') invalid('Only turns and groups can fold or unfold.');
        p.collapsed = operation.op === 'fold';
      }
    } else if (operation.op === 'remove') {
      const ids = descendants(placements, new Set(members.map(p => p.placementId)));
      if (placements.some(p => ids.has(p.placementId) && p.resourceRef.kind === 'task')) invalid('Task cards cannot be removed, including inside groups.');
      placements = placements.filter(p => !ids.has(p.placementId));
    } else if (operation.op === 'move') {
      for (const p of members) p.position = locate(p, operation);
    } else if (operation.op === 'place') {
      const ref = operation.artifactRef;
      const p: CanvasPlacement = { placementId: `placement:${digest([runId, callId, index]).slice(7, 47)}`, resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' }, position: { x: 0, y: 0 }, width: 360, height: 260, collapsed: false, locked: false };
      p.position = locate(p, operation); placements.push(p);
    }
  }
  const changes: PlacementChange[] = [];
  for (const [index, before] of area.placements.entries()) {
    const after = placements.find(p => p.placementId === before.placementId);
    if (canonicalJson(before) !== canonicalJson(after ?? null)) changes.push({ placementId: before.placementId, index, before: structuredClone(before), ...(after ? { after: structuredClone(after) } : {}) });
  }
  for (const [index, after] of placements.entries()) if (!area.placements.some(p => p.placementId === after.placementId)) changes.push({ placementId: after.placementId, index, after: structuredClone(after) });
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const update = assertContract<CanvasTaskAreaUpdate>('CanvasTaskAreaUpdate', { ...fields, placements, expectedRevision: revision, expectedBoardRevision: boardRevision });
  return { update, patch: { changes }, touched };
}

export class CanvasAgentEdits {
  private areas?: CanvasTaskAreas;
  constructor(private readonly service: AiMoSessionService) {}

  private area(record: RunRecord): CanvasTaskArea {
    const actor = actorOf(record);
    this.service.project(actor, record.projectId);
    const scope = arrangementArea(this.service.store, record);
    if (!scope) fail(409, 'canvas_area_ambiguous', 'conflict', 'This run must belong to exactly one task area.');
    // Read stored revision, not a projection that can change before the CAS.
    return this.service.store.require<CanvasTaskArea>('canvas_task_area', scope.areaId);
  }

  list(record: RunRecord): unknown {
    const area = this.area(record), store = this.service.store, protectedSet = protectedIds(area, store);
    return { areaId: area.areaId, areaRevision: area.revision, placements: area.placements.slice(0, 150).map(p => ({
      placementId: p.placementId, kind: p.resourceRef.kind, name: Array.from(nameOf(area, store, p)).slice(0, 60).join(''),
      ...(turnOf(area, store, p) !== undefined ? { turn: turnOf(area, store, p) } : {}), ...(p.parentPlacementId ? { parentPlacementId: p.parentPlacementId } : {}),
      collapsed: p.collapsed, locked: p.locked, protected: protectedSet.has(p.placementId) || p.resourceRef.kind === 'task' && !!store.get('canvas_row_interaction', recordKey(area.areaId, p.resourceRef.resourceId)),
    })), truncated: area.placements.length > 150 };
  }

  applyOrPropose(record: RunRecord, callId: string, operations: CanvasEditOperation[], reason = ''): CanvasEditMessage {
    return this.service.store.transaction(() => {
      const area = this.area(record), store = this.service.store, actor = actorOf(record);
      for (const operation of operations) if (operation.op === 'place') {
        const artifact = this.service.artifacts.authorize(actor, operation.artifactRef);
        if (artifact.projectId !== record.projectId || artifact.availability !== 'available') fail(403, 'canvas_artifact_forbidden', 'auth', 'Place only available artifacts from this project.');
      }
      const translated = translate(area, operations, record.run.runId, callId), protectedSet = protectedIds(area, store);
      for (const op of operations) if (op.op === 'fold' || op.op === 'unfold') for (const id of op.targets) {
        const p = area.placements.find(p => p.placementId === id);
        if (p?.resourceRef.kind === 'task' && store.get('canvas_row_interaction', recordKey(area.areaId, p.resourceRef.resourceId))) protectedSet.set(id, 'human_turn');
      }
      const protectedTargets = area.placements.filter(p => translated.touched.has(p.placementId) && protectedSet.has(p.placementId) && !named(area, store, p, record.run.frozenInput.intent)).map(p => ({ placementId: p.placementId, why: protectedSet.get(p.placementId)! }));
      const author: AgentAuthor = { kind: 'agent', runId: record.run.runId, toolCallId: callId, at: now() };
      const status = approvalModeOf(record.run.frozenInput) === 'ask' || protectedTargets.length ? 'suggested' : 'applied';
      translated.update.expectedBoardRevision = this.service.board(actor, area.boardId).revision;
      const saved = status === 'applied' ? (this.areas ??= new CanvasTaskAreas(this.service)).update(actor, area.areaId, translated.update, author) : area;
      const value: CanvasEditMessage = { status, author, reason, areaId: area.areaId, areaRevision: saved.revision, operations, patch: translated.patch, protected: protectedTargets };
      const messageId = `canvas-edit:${record.run.runId}:${digest(callId).slice(-24)}`;
      publishRowMessage(store, record, assertContract<Message>('Message', { messageId, runId: record.run.runId, role: 'tool', text: canonicalJson(value), artifactRefs: [], createdAt: author.at, tool: { toolCallId: callId, name: 'aimo_canvas_edit', status: 'succeeded' } }));
      return value;
    });
  }

  invoke(record: RunRecord, callId: string, raw: unknown): unknown {
    const request = validateCanvasEdit(raw);
    return request.action === 'list' ? this.list(record) : this.applyOrPropose(record, callId, request.operations!, request.reason);
  }
}
