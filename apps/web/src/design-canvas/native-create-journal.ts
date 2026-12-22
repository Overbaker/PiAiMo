// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { nativeCreateJournalText } from './native-create-journal.text.js';
import { assertContract, canonicalJson } from '@aimo/contracts/web';
import type { DesignNativeModuleCreate } from '@aimo/contracts/web';
export interface PendingNativeCreate { areaId?: string; request: DesignNativeModuleCreate }
export class NativeCreateJournal {
  constructor(private readonly key: string, private readonly storage: Pick<Storage, 'getItem' | 'setItem'>) {}
  list(): PendingNativeCreate[] {
    const values: unknown = JSON.parse(this.storage.getItem(this.key) ?? '[]');
    if (!Array.isArray(values) || values.length > 32) throw Error(nativeCreateJournalText.invalid);
    return values.map(value => {
      if (!value || typeof value !== 'object' || value.areaId !== undefined && (typeof value.areaId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.areaId))) throw Error(nativeCreateJournalText.invalid);
      return { ...(value.areaId ? { areaId: value.areaId } : {}), request: assertContract<DesignNativeModuleCreate>('DesignNativeModuleCreate', value.request) };
    });
  }
  begin(request: DesignNativeModuleCreate, areaId?: string): PendingNativeCreate {
    assertContract('DesignNativeModuleCreate', request);
    const entries = this.list();
    const existing = entries.find(value => value.request.executionId === request.executionId && canonicalJson(value.request.snapshotRef) === canonicalJson(request.snapshotRef));
    if (existing) {
      if (existing.request.title !== request.title) throw Error(nativeCreateJournalText.unconfirmed);
      return existing;
    }
    if (entries.length >= 32) throw Error(nativeCreateJournalText.checkFirst);
    const entry = { ...(areaId ? { areaId } : {}), request: structuredClone(request) };
    this.storage.setItem(this.key, JSON.stringify([...entries, entry]));
    return entry;
  }
  complete(id: string): void { this.storage.setItem(this.key, JSON.stringify(this.list().filter(value => value.request.clientRequestId !== id))); }
}
