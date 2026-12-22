// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { storeText as text } from './store.text.js';
import type { Artifact, ArtifactRef, CanvasVisualAction, CanvasTaskArea, DeviceFileRef, TargetAddress } from '@aimo/contracts/web';

export const LOCAL_DRAFT_DATABASE = 'aimo-local-drafts';
export const LOCAL_DRAFT_SCHEMA_VERSION = 2;
export type DraftScope = { principalId: string; projectId: string };
export type DraftState = 'local' | 'unsaved' | 'syncing' | 'synced' | 'missing' | 'failed' | 'device';
export type SketchReference = ArtifactRef | { kind: 'local-draft'; draftId: string; revision: number };
export interface LocalDraftRecord extends DraftScope {
  schemaVersion: 1; draftId: string; boardId: string; areaId: string; revision: number;
  name: string; mediaType: string; kind: Artifact['kind']; size: number; contentHash?: string;
  state: DraftState; uploadIntentId: string; artifact?: Artifact; error?: string;
  position: { x: number; y: number }; width: number; height: number; page: number; rotation: 0 | 90 | 180 | 270;
  selected: boolean; parents: Array<{ draftId: string; revision: number }>; parentRefs: ArtifactRef[];
  /** Marks drawn on the draft: a point, a region (`end`), or a drawn stroke (`points`, with its colour and width); text is optional for strokes. */
  annotations?: Array<{ point: { x: number; y: number }; end?: { x: number; y: number }; points?: Array<{ x: number; y: number }>; color?: string; width?: number; text?: string; page?: number; annotationId?: string }>;
  relationId?: string; sourcePlacementId?: string; sourceNote?: string; createdAt: string; updatedAt: string; promoted?: boolean;
  /**
   * The group box this draft is drawn in, kept on this browser only; `position` is then relative to the box.
   * `groupOrigin` is where the box was last drawn on the canvas, so the draft stays in place while the box is gone.
   */
  groupPlacementId?: string; groupOrigin?: { x: number; y: number };
  deviceTransfers?: Record<string, { clientRequestId: string; transferId?: string; fileRef?: DeviceFileRef }>;
  deviceFileRef?: DeviceFileRef; deviceName?: string; inputSource?: 'cloud' | 'device'; selectedTarget?: TargetAddress;
}
export interface PreparationJournal extends DraftScope {
  signature: string; requestId: string; areaId: string; dependencies: Array<{ draftId: string; revision: number }>;
  action?: CanvasVisualAction; inputs?: Pick<CanvasTaskArea['draft'], 'references' | 'taskInput' | 'modelViews' | 'preference' | 'deviceFiles' | 'executionContext' | 'deliveryProfile'>; parallel?: boolean; accepted?: boolean; updatedAt: string;
}
const scopeKey = (scope: DraftScope): string => JSON.stringify([scope.principalId, scope.projectId]);
const recordKey = (scope: DraftScope, id: string): string => JSON.stringify([scope.principalId, scope.projectId, id]);
const request = <T>(value: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error ?? new Error(text.readFailed)); });

/** Metadata and original bytes share one transaction; a completed write is the local durability boundary. */
export class LocalDraftStore {
  private database?: Promise<IDBDatabase>;
  constructor(readonly factory: IDBFactory | undefined = globalThis.indexedDB, readonly name = LOCAL_DRAFT_DATABASE) {}
  private open(): Promise<IDBDatabase> {
    if (this.database) return this.database;
    this.database = new Promise((resolve, reject) => {
      if (!this.factory) { reject(new Error(text.unavailable)); return; }
      const pending = this.factory.open(this.name, LOCAL_DRAFT_SCHEMA_VERSION);
      pending.onupgradeneeded = () => {
        const database = pending.result;
        if (!database.objectStoreNames.contains('drafts')) { const store = database.createObjectStore('drafts', { keyPath: 'key' }); store.createIndex('scope', 'scope'); }
        else if (!pending.transaction!.objectStore('drafts').indexNames.contains('scope')) pending.transaction!.objectStore('drafts').createIndex('scope', 'scope');
        for (const name of ['blobs', 'journals', 'leases']) if (!database.objectStoreNames.contains(name)) database.createObjectStore(name, { keyPath: 'key' });
      };
      pending.onsuccess = () => { const database = pending.result; database.onversionchange = () => { database.close(); this.database = undefined; }; resolve(database); };
      pending.onerror = () => { this.database = undefined; reject(pending.error ?? new Error(text.openFailed)); };
      pending.onblocked = () => reject(new Error(text.blocked));
    });
    return this.database;
  }
  private async transaction<T>(names: string[], mode: IDBTransactionMode, operation: (transaction: IDBTransaction) => Promise<T> | T): Promise<T> {
    const database = await this.open(), transaction = database.transaction(names, mode);
    const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error(text.saveIncomplete)); transaction.onerror = () => {}; });
    try { const result = await operation(transaction); await done; return result; }
    catch (error) { try { transaction.abort(); } catch { /* already completed */ } await done.catch(() => {}); throw error; }
  }
  async put(record: LocalDraftRecord, blob?: Blob): Promise<void> {
    if (!record.principalId || !record.projectId || record.schemaVersion !== 1) throw new Error(text.invalidScope);
    if (blob && blob.size !== record.size) throw new Error(text.sizeMismatch);
    await this.transaction(['drafts', 'blobs'], 'readwrite', transaction => {
      const key = recordKey(record, record.draftId);
      transaction.objectStore('drafts').put({ key, scope: scopeKey(record), record });
      if (blob) transaction.objectStore('blobs').put({ key, blob });
    });
  }
  async list(scope: DraftScope): Promise<LocalDraftRecord[]> {
    return this.transaction(['drafts', 'blobs'], 'readonly', async transaction => {
      const values = await request<Array<{ record: LocalDraftRecord }>>(transaction.objectStore('drafts').index('scope').getAll(scopeKey(scope)));
      return Promise.all(values.filter(value => value.record.schemaVersion === 1 && value.record.principalId === scope.principalId && value.record.projectId === scope.projectId).map(async ({ record }) => {
        const bytes = await request<{ blob: Blob } | undefined>(transaction.objectStore('blobs').get(recordKey(scope, record.draftId)));
        return !bytes && !record.artifact ? { ...record, state: 'missing' as const, error: text.missingOriginal } : record.state === 'syncing' ? { ...record, state: 'local' as const } : record;
      }));
    });
  }
  async blob(scope: DraftScope, draftId: string): Promise<Blob | undefined> {
    return this.transaction(['blobs'], 'readonly', async transaction => (await request<{ blob: Blob } | undefined>(transaction.objectStore('blobs').get(recordKey(scope, draftId))))?.blob);
  }
  async remove(scope: DraftScope, draftId: string): Promise<void> {
    await this.transaction(['drafts', 'blobs'], 'readwrite', transaction => { const key = recordKey(scope, draftId); transaction.objectStore('drafts').delete(key); transaction.objectStore('blobs').delete(key); });
  }
  /** Cleanup only reproduces synchronized copies. Local-only originals always require explicit removal. */
  async cleanup(scope: DraftScope, keep: ReadonlySet<string>): Promise<number> {
    const records = await this.list(scope); let reclaimed = 0;
    for (const record of records) if (record.artifact && record.promoted && !keep.has(record.draftId)) {
      const bytes = await this.blob(scope, record.draftId);
      if (bytes) { await this.transaction(['blobs'], 'readwrite', transaction => { transaction.objectStore('blobs').delete(recordKey(scope, record.draftId)); }); reclaimed += bytes.size; }
    }
    return reclaimed;
  }
  async preparation(value: Omit<PreparationJournal, 'requestId' | 'updatedAt'>): Promise<PreparationJournal> {
    return this.transaction(['journals'], 'readwrite', async transaction => {
      const store = transaction.objectStore('journals'), key = recordKey(value, value.signature);
      const existing = await request<{ value: PreparationJournal } | undefined>(store.get(key));
      if (existing) return existing.value;
      const result = { ...value, requestId: crypto.randomUUID(), updatedAt: new Date().toISOString() };
      store.put({ key, value: result }); return result;
    });
  }
  async savePreparation(value: PreparationJournal): Promise<void> {
    await this.transaction(['journals'], 'readwrite', transaction => { transaction.objectStore('journals').put({ key: recordKey(value, value.signature), value: { ...value, updatedAt: new Date().toISOString() } }); });
  }
  async claim(scope: DraftScope, id: string, owner: string, duration = 30_000): Promise<boolean> {
    return this.transaction(['leases'], 'readwrite', async transaction => {
      const store = transaction.objectStore('leases'), key = recordKey(scope, id), existing = await request<{ owner: string; expires: number } | undefined>(store.get(key));
      if (existing && existing.owner !== owner && existing.expires > Date.now()) return false;
      store.put({ key, owner, expires: Date.now() + duration }); return true;
    });
  }
  async release(scope: DraftScope, id: string, owner: string): Promise<void> {
    await this.transaction(['leases'], 'readwrite', async transaction => {
      const store = transaction.objectStore('leases'), key = recordKey(scope, id), existing = await request<{ owner: string } | undefined>(store.get(key));
      if (existing?.owner === owner) store.delete(key);
    });
  }
  async close(): Promise<void> { const database = this.database; this.database = undefined; if (database) (await database.catch(() => undefined))?.close(); }
}

export function draftDependencyClosure(records: readonly LocalDraftRecord[], selected: ReadonlyArray<{ draftId: string; revision: number }>): LocalDraftRecord[] {
  const byId = new Map(records.map(value => [value.draftId, value])), visited = new Set<string>(), visiting = new Set<string>(), result: LocalDraftRecord[] = [];
  const walk = (dependency: { draftId: string; revision: number }): void => {
    const value = byId.get(dependency.draftId);
    if (!value || value.revision !== dependency.revision) throw new Error(text.dependencyChanged);
    if (visiting.has(value.draftId)) throw new Error(text.cyclicDependency);
    if (visited.has(value.draftId)) return;
    visiting.add(value.draftId); for (const parent of value.parents) walk(parent); visiting.delete(value.draftId); visited.add(value.draftId); result.push(value);
  };
  for (const dependency of selected) walk(dependency); return result;
}
