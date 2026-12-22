// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson, type CanvasPlacement, type CanvasTaskArea, type Message, type Run } from '@aimo/contracts/web';
import type { CanvasEdit } from './canvas-history.js';

export type CanvasEditPatch = Extract<CanvasEdit, { kind: 'patch' }>;
export interface CanvasEditMessage {
  messageId: string;
  status: 'suggested' | 'applied';
  author: { kind: 'agent'; runId: string; toolCallId: string; at: string };
  reason: string;
  areaId: string;
  areaRevision: number;
  operations: Array<{ op: string; targets: string[] }>;
  patch: CanvasEditPatch;
  protected: Array<{ placementId: string; why: string }>;
}

const verbs = new Set(['group', 'ungroup', 'rename_group', 'fold', 'unfold', 'place', 'remove', 'move']);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): string => assertContract<string>('ProtocolId', value);

/** REVIEW D4's tool message is the interface; no inference from assistant prose or area snapshots. */
export function canvasEditMessage(message: Message): CanvasEditMessage | undefined {
  if (message.role !== 'tool' || message.tool?.name !== 'aimo_canvas_edit' || message.incomplete || message.text.length > 1048576) return;
  try {
    const value = JSON.parse(message.text);
    if (!object(value) || !['suggested', 'applied'].includes(value.status as string) || !object(value.author) || value.author.kind !== 'agent') return;
    const author = { kind: 'agent' as const, runId: id(value.author.runId), toolCallId: id(value.author.toolCallId), at: assertContract<string>('UtcTimestamp', value.author.at) };
    if (message.runId !== author.runId || !message.messageId.startsWith(`canvas-edit:${author.runId}:`)) return;
    if (typeof value.reason !== 'string' || [...value.reason].length > 80 || !Number.isSafeInteger(value.areaRevision) || (value.areaRevision as number) < 0) return;
    if (!Array.isArray(value.operations) || !value.operations.length || value.operations.length > 20) return;
    const operations = value.operations.map((operation: unknown) => {
      if (!object(operation) || !verbs.has(operation.op as string) || !Array.isArray(operation.targets) || operation.targets.length > 2000 || !operation.targets.length && operation.op !== 'place') throw new Error();
      return { ...operation, op: operation.op as string, targets: operation.targets.map(id) };
    });
    if (!object(value.patch) || !Array.isArray(value.patch.changes) || !value.patch.changes.length || value.patch.changes.length > 2000) return;
    const seen = new Set<string>();
    const changes = value.patch.changes.map((change: unknown) => {
      if (!object(change) || !Number.isSafeInteger(change.index) || (change.index as number) < 0 || (change.index as number) >= 2000) throw new Error();
      const placementId = id(change.placementId);
      if (seen.has(placementId)) throw new Error();
      seen.add(placementId);
      const before = change.before === undefined ? undefined : assertContract<CanvasPlacement>('CanvasPlacement', change.before);
      const after = change.after === undefined ? undefined : assertContract<CanvasPlacement>('CanvasPlacement', change.after);
      if (!before && !after || before && before.placementId !== placementId || after && after.placementId !== placementId || canonicalJson(before ?? null) === canonicalJson(after ?? null)) throw new Error();
      return { placementId, index: change.index as number, ...(before ? { before } : {}), ...(after ? { after } : {}) };
    });
    if (!Array.isArray(value.protected) || value.protected.length > 2000) return;
    const protectedTargets = value.protected.map((target: unknown) => {
      if (!object(target) || typeof target.why !== 'string') throw new Error();
      return { placementId: id(target.placementId), why: target.why };
    });
    return { messageId: message.messageId, status: value.status as CanvasEditMessage['status'], author, reason: value.reason, areaId: id(value.areaId), areaRevision: value.areaRevision as number,
      operations, patch: { kind: 'patch', changes }, protected: protectedTargets };
  } catch { return; }
}

export function canvasEditMessages(run: Run, messages: readonly Message[]): CanvasEditMessage[] {
  const byId = new Map(messages.filter(message => message.runId === run.runId).map(message => [message.messageId, message]));
  return [...byId.values()].flatMap(message => { const parsed = canvasEditMessage(message); return parsed ? [parsed] : []; });
}

/** Absent before/after means the id must be absent too (adding/removing a card). */
export function patchApplies(area: CanvasTaskArea, patch: CanvasEditPatch, side: 'before' | 'after' = 'before'): boolean {
  const current = new Map(area.placements.map(placement => [placement.placementId, placement]));
  return patch.changes.every(change => canonicalJson(current.get(change.placementId) ?? null) === canonicalJson(change[side] ?? null));
}
