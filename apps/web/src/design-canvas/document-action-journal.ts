// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { documentActionJournalText } from './document-action-journal.text.js';
import { assertContract, canonicalJson } from '@aimo/contracts/web';
import type { CanvasDocumentAction, CanvasDocumentActionReceipt, DesignModuleVersionRef, TargetAddress } from '@aimo/contracts/web';

/** `placement`: where a view capture's image goes; the entry stays until the image is placed, not just captured. */
export interface PendingDocumentAction { areaId?: string; placement?: { x: number; y: number }; attempts: number; request: CanvasDocumentAction }
const validPlacement = (value: unknown): value is { x: number; y: number } => !!value && typeof value === 'object' && Number.isFinite((value as { x: unknown }).x) && Number.isFinite((value as { y: unknown }).y);
/**
 * A confirmed exact open, kept by its stable request identity until the opened document is bound.
 * Recorded by whichever path confirmed it (the open dialog or a task-panel retry).
 */
export interface ConfirmedExactOpen { clientRequestId: string; moduleRef: DesignModuleVersionRef; executionId: string; target: TargetAddress; confirmedAt: string }
const MAX_EXACT_OPENS = 16;
const signature = ({ clientRequestId: _id, ...request }: CanvasDocumentAction): string => canonicalJson(request);

/** Persist before dispatch; only a confirmed, projected receipt removes the identity. */
export class DocumentActionJournal {
  private entries: PendingDocumentAction[] = [];
  private problem?: string;
  private opens?: ConfirmedExactOpen[];
  constructor(private readonly key: string, private readonly storage: Pick<Storage, 'getItem' | 'setItem'>) {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? '[]');
      if (!Array.isArray(parsed) || parsed.length > 32) throw Error('invalid entries');
      this.entries = parsed.map(value => {
        if (!value || typeof value !== 'object' || value.areaId !== undefined && (typeof value.areaId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.areaId))) throw Error('invalid area');
        if (value.placement !== undefined && !validPlacement(value.placement)) throw Error('invalid placement');
        return { ...(value.areaId ? { areaId: value.areaId } : {}), ...(value.placement ? { placement: { x: value.placement.x, y: value.placement.y } } : {}), attempts: Number.isSafeInteger(value.attempts) && value.attempts > 0 ? value.attempts : 2, request: assertContract<CanvasDocumentAction>('CanvasDocumentAction', value.request) };
      });
    } catch { this.problem = documentActionJournalText.readFailed; }
  }
  list(): PendingDocumentAction[] { return structuredClone(this.entries); }
  begin(request: CanvasDocumentAction, areaId?: string, placement?: { x: number; y: number }): PendingDocumentAction {
    if (this.problem) throw Error(this.problem);
    assertContract('CanvasDocumentAction', request);
    const byId = this.entries.find(value => value.request.clientRequestId === request.clientRequestId);
    if (byId && signature(byId.request) !== signature(request)) throw Error(documentActionJournalText.inputChanged);
    const existing = byId ?? this.entries.find(value => signature(value.request) === signature(request));
    if (existing) {
      const updated = { ...existing, attempts: existing.attempts + 1 };
      const next = this.entries.map(value => value === existing ? updated : value);
      try { this.storage.setItem(this.key, JSON.stringify(next)); } catch { throw Error(documentActionJournalText.saveFailed); }
      this.entries = next; return structuredClone(updated);
    }
    if (this.entries.length >= 32) throw Error(documentActionJournalText.checkPending);
    const entry = { ...(areaId ? { areaId } : {}), ...(placement && validPlacement(placement) ? { placement: { x: placement.x, y: placement.y } } : {}), attempts: 1, request: structuredClone(request) };
    const next = [...this.entries, entry];
    try { this.storage.setItem(this.key, JSON.stringify(next)); } catch { throw Error(documentActionJournalText.saveFailed); }
    this.entries = next;
    return structuredClone(entry);
  }
  /** Confirmed exact opens, oldest first; unreadable records are dropped, never guessed. */
  exactOpens(): ConfirmedExactOpen[] {
    if (!this.opens) {
      try {
        const parsed: unknown = JSON.parse(this.storage.getItem(this.key + '.exact-opens') ?? '[]');
        this.opens = (Array.isArray(parsed) ? parsed.slice(-MAX_EXACT_OPENS) : []).flatMap(value => {
          try {
            const moduleRef = assertContract<DesignModuleVersionRef>('DesignModuleVersionRef', { moduleId: value.moduleRef.moduleId, version: value.moduleRef.version });
            return [{ clientRequestId: assertContract<string>('ProtocolId', value.clientRequestId), moduleRef, executionId: assertContract<string>('ProtocolId', value.executionId), target: assertContract<TargetAddress>('TargetAddress', value.target), confirmedAt: String(value.confirmedAt) }];
          } catch { return []; }
        });
      } catch { this.opens = []; }
    }
    return structuredClone(this.opens);
  }
  /** Drops the confirmed opens of one module version once one of them is bound. */
  forgetExactOpens(moduleRef: DesignModuleVersionRef): void {
    const next = this.exactOpens().filter(value => value.moduleRef.moduleId !== moduleRef.moduleId || value.moduleRef.version !== moduleRef.version);
    try { this.storage.setItem(this.key + '.exact-opens', JSON.stringify(next)); } catch { /* the service binding is authoritative */ }
    this.opens = next;
  }
  private recordExactOpen(clientRequestId: string, receipt: CanvasDocumentActionReceipt): void {
    const request = this.entries.find(value => value.request.clientRequestId === clientRequestId)?.request;
    if (!request || request.action !== 'open_exact' || !request.moduleRef || receipt.action !== 'open_exact' || !receipt.target) return;
    const record: ConfirmedExactOpen = { clientRequestId, moduleRef: { moduleId: request.moduleRef.moduleId, version: request.moduleRef.version }, executionId: receipt.executionId, target: structuredClone(receipt.target), confirmedAt: new Date().toISOString() };
    const next = [...this.exactOpens().filter(value => value.clientRequestId !== clientRequestId), record].slice(-MAX_EXACT_OPENS);
    try { this.storage.setItem(this.key + '.exact-opens', JSON.stringify(next)); } catch { throw Error(documentActionJournalText.openRecordFailed); }
    this.opens = next;
  }
  /** An `open_exact` receipt is recorded for binding before its request identity is released. */
  complete(clientRequestId: string, receipt?: CanvasDocumentActionReceipt): void {
    if (receipt) this.recordExactOpen(clientRequestId, receipt);
    const next = this.entries.filter(value => value.request.clientRequestId !== clientRequestId);
    try { this.storage.setItem(this.key, JSON.stringify(next)); } catch { throw Error(documentActionJournalText.clearFailed); }
    this.entries = next;
  }
}
