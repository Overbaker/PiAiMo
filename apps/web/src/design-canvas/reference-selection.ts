// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readableReferenceTitle } from './conversation-inputs.js';
import { referenceSelectionText } from './reference-selection.text.js';
import { assertContract, canonicalJson } from '@aimo/contracts/web';
import type { BoardCard, CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';

export interface ReferenceGroup { groupId: string; memberIds: string[]; referenceKeys: string[]; resourceIds?: string[]; loose?: boolean; label?: string }
export const inputKey = (card: BoardCard): string => JSON.stringify([card.artifactRef.artifactId, card.artifactRef.version, card.pageId]);

export function selectedReferenceIds(selected: readonly string[], clicked: string): readonly string[] {
  return selected.includes(clicked) ? selected : [clicked];
}

export function partitionReferenceSelection(placements: readonly CanvasPlacement[], ids: readonly string[]): { placed: string[]; local: string[] } {
  const placed = new Set(placements.map(value => value.placementId));
  return { placed: ids.filter(id => placed.has(id)), local: ids.filter(id => !placed.has(id)) };
}

export function groupMembers(placements: readonly CanvasPlacement[], groupId: string): CanvasPlacement[] {
  const seen = new Set<string>([groupId]), members: CanvasPlacement[] = [];
  const visit = (id: string): void => {
    for (const placement of placements) {
      if (placement.parentPlacementId !== id || seen.has(placement.placementId)) continue;
      seen.add(placement.placementId);
      if (placement.resourceRef.kind === 'group') visit(placement.placementId); else members.push(placement);
    }
  };
  visit(groupId); return members;
}

export function expandReferenceSelection(placements: readonly CanvasPlacement[], ids: readonly string[]): CanvasPlacement[] {
  const byId = new Map(placements.map(value => [value.placementId, value])), seen = new Set<string>();
  return ids.flatMap(id => {
    const placement = byId.get(id); if (!placement) return [];
    return placement.resourceRef.kind === 'group' ? groupMembers(placements, id) : [placement];
  }).filter(value => { if (seen.has(value.placementId)) return false; seen.add(value.placementId); return true; });
}

export function uniqueReferences(cards: readonly BoardCard[]): BoardCard[] {
  const seen = new Set<string>();
  return cards.filter(card => { const key = inputKey(card); if (seen.has(key)) return false; seen.add(key); return true; });
}

export function orderReferenceCards(placements: readonly CanvasPlacement[], cards: readonly BoardCard[], selection: readonly string[], resolve: (placement: CanvasPlacement) => BoardCard | undefined): BoardCard[] {
  const byId = new Map(placements.map(value => [value.placementId, value]));
  const ordered = selection.flatMap(id => {
    const placement = byId.get(id), members = placement?.resourceRef.kind === 'group' ? groupMembers(placements, id) : placement ? [placement] : [];
    if (!members.length) return cards.filter(card => card.cardId === id);
    return members.flatMap(member => {
      const shown = resolve(member);
      return cards.find(card => card.cardId === member.placementId || shown && inputKey(card) === inputKey(shown)) ?? [];
    });
  });
  return uniqueReferences([...ordered, ...cards]);
}

export function liveReferenceGroups(area: CanvasTaskArea, groups: readonly ReferenceGroup[]): ReferenceGroup[] {
  const keys = new Set(area.draft.references.map(inputKey));
  return groups.filter(group => (area.placements.some(value => value.placementId === group.groupId && (value.resourceRef.kind === 'group' || group.loose)) || area.workflowLayouts?.some(layout => layout.groups?.some(value => `workflow-group:${value.groupId}` === group.groupId))) && (group.referenceKeys.some(key => keys.has(key)) || !!group.resourceIds?.length));
}

export type ReferenceChip = { kind: 'group'; group: ReferenceGroup; label: string } | { kind: 'card'; card: BoardCard };
export function referenceChips(area: CanvasTaskArea, groups: readonly ReferenceGroup[]): ReferenceChip[] {
  const live = liveReferenceGroups(area, groups), emitted = new Set<string>();
  const chipOf = (group: ReferenceGroup): ReferenceChip => {
    const workflow = area.workflowLayouts?.flatMap(layout => layout.groups ?? []).find(value => `workflow-group:${value.groupId}` === group.groupId);
    const placement = area.placements.find(value => value.placementId === group.groupId);
    const ids = [group.groupId, placement?.resourceRef.resourceId, ...group.resourceIds ?? []];
    const title = [placement?.resourceRef.label, workflow?.title, group.label].find(value => readableReferenceTitle(value, ids)) ?? referenceSelectionText.group;
    const count = workflow?.instanceIds.length ?? groupMembers(area.placements, group.groupId).length;
    return { kind: 'group', group, label: group.loose ? title : referenceSelectionText.cardCount(title, count) };
  };
  const chips = area.draft.references.flatMap((card): ReferenceChip[] => {
    const owner = live.find(group => group.referenceKeys.includes(inputKey(card)));
    if (!owner) return [{ kind: 'card', card }];
    if (emitted.has(owner.groupId)) return []; emitted.add(owner.groupId);
    return [chipOf(owner)];
  });
  return [...chips, ...live.filter(group => !emitted.has(group.groupId)).map(chipOf)];
}

/** One dock reference chip: documents of the conversation, then referenced cards and groups. */
export interface DockReference { key: string; name: string; title: string; chip?: ReferenceChip; /** Local originals are removed through their own record. */ remove?: () => void }
/** Longest chip name before it is shortened; the full name stays in the chip's title. */
export const DOCK_REFERENCE_NAME_LIMIT = 24;
export const shortReferenceName = (name: string): string => Array.from(name).length > DOCK_REFERENCE_NAME_LIMIT ? `${Array.from(name).slice(0, DOCK_REFERENCE_NAME_LIMIT - 1).join('')}…` : name;
/**
 * The dock lists each input once: cards by exact artifact version (two cards of one file are one input),
 * groups by group, documents by their shown title (D16 4).
 */
export function dockReferences(documents: ReadonlyArray<{ key: string; name: string; title: string }>, chips: readonly ReferenceChip[], nameOf: (chip: ReferenceChip) => string, titleOf: (chip: ReferenceChip, name: string) => string = (_chip, name) => name, locals: ReadonlyArray<{ key: string; name: string; title: string; remove: () => void }> = []): DockReference[] {
  const seen = new Set<string>(), result: DockReference[] = [];
  const add = (key: string, item: DockReference) => { if (seen.has(key)) return; seen.add(key); result.push(item); };
  for (const document of documents) add(`document:${document.name}`, { key: document.key, name: document.name, title: document.title });
  for (const chip of chips) {
    const name = nameOf(chip);
    if (chip.kind === 'group') add(`group:${chip.group.groupId}`, { key: chip.group.groupId, name, title: titleOf(chip, name), chip });
    else add(`card:${chip.card.artifactRef.artifactId}@${chip.card.artifactRef.version}`, { key: chip.card.cardId, name, title: titleOf(chip, name), chip });
  }
  for (const local of locals) add(`local:${local.key}`, { ...local });
  return result;
}

export function removeGroupReferences(cards: readonly BoardCard[], group: ReferenceGroup, remaining: readonly ReferenceGroup[]): BoardCard[] {
  const keep = new Set(remaining.flatMap(value => value.referenceKeys));
  return cards.filter(card => !group.referenceKeys.includes(inputKey(card)) || keep.has(inputKey(card)));
}

export function expandGroupReferences(area: CanvasTaskArea, groups: readonly ReferenceGroup[], resolve: (placement: CanvasPlacement) => BoardCard | undefined): BoardCard[] {
  const live = liveReferenceGroups(area, groups), emitted = new Set<string>();
  const expand = (group: ReferenceGroup): BoardCard[] => {
    if (emitted.has(group.groupId)) return []; emitted.add(group.groupId);
    if (group.groupId.startsWith('workflow-group:')) {
      const workflow = area.workflowLayouts?.flatMap(layout => layout.groups ?? []).find(value => `workflow-group:${value.groupId}` === group.groupId);
      return (workflow?.instanceIds ?? []).flatMap(id => area.draft.references.find(value => value.cardId === id) ?? []);
    }
    return groupMembers(area.placements, group.groupId).flatMap(member => resolve(member) ?? area.draft.references.find(value => value.cardId === member.placementId) ?? []);
  };
  const cards = area.draft.references.flatMap(card => {
    const owner = live.find(group => !group.loose && group.referenceKeys.includes(inputKey(card)));
    return owner ? expand(owner) : [card];
  });
  return uniqueReferences([...cards, ...live.filter(group => !group.loose && !emitted.has(group.groupId)).flatMap(expand)]);
}

/** The local draft key of an area that has no turn (and so no conversation) yet. */
export const areaDraftKey = (areaId: string): string => `area:${areaId}`;

type TurnDraft = { references: BoardCard[]; groups: ReferenceGroup[]; order: string[]; draft?: CanvasTaskArea['draft']; consumed?: string };
type TurnAddress = { conversationId: string; runId?: string };
const referenceIdentity = (references: readonly BoardCard[]) => JSON.stringify(references.map(card => [card.cardId, card.artifactRef.artifactId, card.artifactRef.version, card.pageId]));
export const sameDraftReferences = (a: readonly BoardCard[], b: readonly BoardCard[]): boolean => referenceIdentity(a) === referenceIdentity(b);

/** Persisted per-round drafts and consumption markers are independent of the server's submission snapshot. */
export class TurnReferenceDrafts {
  private readonly drafts = new Map<string, TurnDraft>();
  private readonly selected = new Map<string, TurnAddress>();
  private consumed: Array<{ areaId: string; requestId: string; intent: string; references: BoardCard[] }> = [];
  constructor(private readonly storageKey?: string) {
    if (!storageKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (Array.isArray(saved?.drafts)) for (const [key, value] of saved.drafts) {
        if (typeof key !== 'string' || !value || !Array.isArray(value.groups) || !Array.isArray(value.order)) continue;
        const draft = assertContract<CanvasTaskArea['draft']>('CanvasAreaDraft', value.draft ?? { intent: '', references: value.references });
        this.drafts.set(key, { references: draft.references, groups: value.groups, order: value.order, ...(value.draft ? { draft } : {}), ...(typeof value.consumed === 'string' ? { consumed: value.consumed } : {}) });
      }
      if (Array.isArray(saved?.selected)) for (const [areaId, address] of saved.selected) if (typeof areaId === 'string' && typeof address?.conversationId === 'string' && (address.runId === undefined || typeof address.runId === 'string')) this.selected.set(areaId, address);
      if (Array.isArray(saved?.consumed)) this.consumed = saved.consumed.filter((value: any) => typeof value?.areaId === 'string' && typeof value.requestId === 'string' && typeof value.intent === 'string' && Array.isArray(value.references)).slice(-256);
    } catch { /* Invalid local data cannot supply a frozen request. */ }
  }
  private persist(required = false): void {
    if (!this.storageKey) return;
    try { localStorage.setItem(this.storageKey, JSON.stringify({ drafts: [...this.drafts], selected: [...this.selected], consumed: this.consumed })); } catch (error) { if (required) throw error; /* Editing remains local when optional storage is unavailable. */ }
  }
  addresses(): Array<[string, TurnAddress]> { return structuredClone([...this.selected]); }
  select(areaId: string, conversationId: string, runId?: string): void { this.selected.set(areaId, { conversationId, ...(runId ? { runId } : {}) }); this.persist(); }
  save(conversationId: string, references: readonly BoardCard[], groups: readonly ReferenceGroup[] = [], order: readonly string[] = [], runId = '', draft?: CanvasTaskArea['draft']): void {
    const old = this.drafts.get(`${conversationId}:${runId}`), consumed = old?.consumed && old.draft?.intent === draft?.intent && sameDraftReferences(old.references, references) ? old.consumed : undefined;
    this.drafts.set(`${conversationId}:${runId}`, structuredClone({ ...(consumed ? { consumed } : {}), references: [...references], groups: [...groups], order: [...order], ...(draft ? { draft } : {}) })); this.persist();
  }
  has(conversationId: string, runId = ''): boolean { return this.drafts.has(`${conversationId}:${runId}`); }
  restore(conversationId: string, runId = ''): TurnDraft { return structuredClone(this.drafts.get(`${conversationId}:${runId}`) ?? { references: [], groups: [], order: [] }); }
  discard(conversationId: string, runId = ''): void { if (this.drafts.delete(`${conversationId}:${runId}`)) this.persist(); }
  clear(conversationId: string, runId = ''): void { this.save(conversationId, [], [], [], runId, { intent: '', references: [] }); }
  consume(areaId: string, conversationId: string, runId: string | undefined, requestId: string, submitted: CanvasTaskArea['draft']): void {
    if (this.consumed.some(value => value.areaId === areaId && value.requestId === requestId)) { this.persist(true); return; }
    this.consumed = [...this.consumed, { areaId, requestId, intent: submitted.intent, references: structuredClone(submitted.references) }].slice(-256);
    const old = this.restore(conversationId, runId), draft = old.draft ?? { intent: '', references: old.references };
    const matching = sameDraftReferences(draft.references, submitted.references);
    const { taskInput, modelViews, ...rest } = draft;
    // The sent model views are consumed with the send; a view captured after it stays for the next turn.
    const sentViews = new Set((submitted.modelViews ?? []).map(view => canonicalJson(view)));
    const keptViews = (modelViews ?? []).filter(view => !sentViews.has(canonicalJson(view)));
    const next = { ...rest, intent: draft.intent === submitted.intent ? '' : draft.intent, references: matching ? [] : draft.references, ...(modelViews || submitted.modelViews ? { modelViews: keptViews } : {}), ...(taskInput && taskInput.runId !== submitted.taskInput?.runId ? { taskInput } : {}) };
    this.drafts.set(`${conversationId}:${runId ?? ''}`, { ...old, references: next.references, groups: matching ? [] : old.groups, order: matching ? [] : old.order, draft: next, consumed: requestId }); this.persist(true);
  }
  sanitize(areaId: string, draft: CanvasTaskArea['draft']): CanvasTaskArea['draft'] {
    if (!this.consumed.some(value => value.areaId === areaId && value.intent === draft.intent && sameDraftReferences(value.references, draft.references))) return draft;
    const { taskInput: _source, ...rest } = draft; return { ...rest, intent: '', references: [] };
  }
}

/** Node refreshes are not selection actions and cannot change the addressed turn. */
export class TurnSelectionChanges {
  private previous = '';
  changed(areaId: string | undefined, ids: readonly string[]): boolean {
    const key = JSON.stringify([areaId ?? null, ids]); if (key === this.previous) return false; this.previous = key; return true;
  }
}
