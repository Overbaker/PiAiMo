// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { canonicalJson, type TargetAddress } from '@aimo/contracts';
import type { ObservedTarget, HostResult } from '@aimo/host-api';
import { isCompatible } from './catalog.js';

export function targetIncarnation(target: TargetAddress): string {
  const metadata = target.kind === 'host_handle' ? target.metadata : target;
  const identity = target.kind === 'router_local' ? { deviceId: target.deviceId, kind: target.kind } : {
    deviceId: target.deviceId, kind: target.kind, hostInstanceId: 'hostInstanceId' in metadata ? metadata.hostInstanceId : '',
    targetKind: 'targetKind' in metadata ? metadata.targetKind : '', scope: 'scope' in metadata ? metadata.scope : '',
    documentId: 'documentId' in metadata ? metadata.documentId : '',
    componentId: 'componentId' in metadata ? metadata.componentId : '',
    ...(target.kind === 'host_handle' ? { opaqueHandle: target.opaqueHandle } : {}),
  };
  return createHash('sha256').update(canonicalJson(identity)).digest('hex');
}

export function targetReference(deviceId: string, incarnation: string): string {
  return 'target:' + createHash('sha256').update(canonicalJson({ deviceId, incarnation })).digest('hex');
}

export interface InstalledTarget {
  incarnation: string;
  generation?: number;
  available: boolean;
  profileKey: string;
  catalogHash: string;
  catalogHashes?: Record<number, string>;
  legacyProfileKey?: string;
}

export function checkTargetIdentity(
  expected: ObservedTarget, actual: InstalledTarget | undefined, snapshotCatalogHash: string | undefined, write: boolean, hashSchemaVersion = 2,
): HostResult<ObservedTarget> {
  if (!actual?.available || actual.incarnation !== expected.incarnation) {
    return { ok: false, error: {
      code: 'target_stale', message: 'The observed target is no longer available. Refresh host context.',
      expected: { incarnation: expected.incarnation, ...(expected.generation === null ? {} : { generation: expected.generation }) },
      actual: { incarnation: actual?.incarnation ?? 'unavailable', ...(actual?.generation === undefined ? {} : { generation: actual.generation }) },
      refresh: true,
    } };
  }
  if (write && ((hashSchemaVersion === 1 ? actual.legacyProfileKey ?? actual.profileKey : actual.profileKey) !== expected.profileKey || snapshotCatalogHash === undefined
    || ![1, 2].includes(hashSchemaVersion) || !isCompatible(snapshotCatalogHash, actual.catalogHashes?.[hashSchemaVersion] ?? actual.catalogHash))) {
    return { ok: false, error: { code: 'catalog_reload_required', message: 'The installed catalog differs from the snapshot. Refresh host context.' } };
  }
  return { ok: true, value: structuredClone(expected) };
}
