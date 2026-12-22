// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { nativeReturnFlowText } from './native-return-flow.text.js';
import { assertContract } from '@aimo/contracts/web';
import type { CanvasDocumentActionReceipt, DesignNativeModuleOrigin, DesignNativeModuleReturn, DesignNativeModuleReturnReceipt, TargetAddress } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';

interface PendingReturn { origin: DesignNativeModuleOrigin; captureId: string; publishId: string; areaId?: string; publication?: DesignNativeModuleReturn }

/** Only resumes explicit user actions; does not schedule workflows or grant host access. */
export async function publishNativeChanges(options: {
  api: ApiClient; key: string; moduleId: string; version: number; areaId?: string;
  check(): void;
  capture(target: TargetAddress, requestId: string, areaId?: string): Promise<CanvasDocumentActionReceipt>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}): Promise<DesignNativeModuleReturnReceipt> {
  const { api, storage, key, moduleId, version, check } = options;
  check();
  let pending: PendingReturn | undefined;
  let raw: string | null;
  try { raw = storage.getItem(key); } catch { throw Error(nativeReturnFlowText.readFailed); }
  if (raw) {
    const value = JSON.parse(raw) as PendingReturn;
    const origin = assertContract<DesignNativeModuleOrigin>('DesignNativeModuleOrigin', value.origin);
    if (origin.moduleRef.moduleId !== moduleId || origin.moduleRef.version !== version || value.areaId !== undefined && (typeof value.areaId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.areaId))) throw Error(nativeReturnFlowText.mismatch);
    pending = { origin, captureId: assertContract<string>('ProtocolId', value.captureId), publishId: assertContract<string>('ProtocolId', value.publishId), ...(value.areaId ? { areaId: value.areaId } : {}), ...(value.publication ? { publication: assertContract<DesignNativeModuleReturn>('DesignNativeModuleReturn', value.publication) } : {}) };
    if (pending.publication && (pending.publication.clientRequestId !== pending.publishId || pending.publication.sourceVersion !== version || pending.publication.expectedRevision !== origin.moduleRevision)) throw Error(nativeReturnFlowText.baselineMismatch);
  }
  const save = () => { check(); try { storage.setItem(key, JSON.stringify(pending)); } catch { throw Error(nativeReturnFlowText.saveFailed); } };
  if (!pending) {
    const origin = await api.request<DesignNativeModuleOrigin>('getDesignNativeModuleOrigin', { params: { id: moduleId, version: String(version) } });
    check();
    if (origin.moduleRef.moduleId !== moduleId || origin.moduleRef.version !== version) throw Error(nativeReturnFlowText.sourceMismatch);
    if (origin.currentVersion !== version) throw Error(nativeReturnFlowText.newerVersion);
    pending = { origin, captureId: crypto.randomUUID(), publishId: crypto.randomUUID(), ...(options.areaId ? { areaId: options.areaId } : {}) };
    save();
  }
  if (!pending.publication) {
    const source = pending.origin.sourceTarget;
    const target = assertContract<TargetAddress>('TargetAddress', source.kind === 'host_handle'
      ? { ...source.metadata, kind: 'host_selector', deviceId: source.deviceId, targetGeneration: pending.origin.generation }
      : { ...source, targetGeneration: pending.origin.generation });
    check();
    const captured = await options.capture(target, pending.captureId, pending.areaId);
    check();
    if (captured.action !== 'snapshot' || captured.artifactRefs.length !== 1) throw Error(nativeReturnFlowText.snapshotIncomplete);
    pending.publication = { clientRequestId: pending.publishId, expectedRevision: pending.origin.moduleRevision, sourceVersion: version, executionId: captured.executionId, snapshotRef: captured.artifactRefs[0]! };
    save();
  }
  check();
  const receipt = await api.request<DesignNativeModuleReturnReceipt>('publishDesignNativeModuleReturn', { params: { id: moduleId }, body: pending.publication });
  check(); storage.removeItem(key);
  return receipt;
}
