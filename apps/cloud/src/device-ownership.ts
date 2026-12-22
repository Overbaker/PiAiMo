// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Device } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import type { DeviceRecord } from './auth.js';
import { fail } from './store.js';

export type StoredDevice = Omit<DeviceRecord, 'device'> & { device: Omit<Device, 'ownerPrincipalId'> & { ownerPrincipalId?: string | null; projectId?: string } };
export interface OwnershipConfirmation { deviceId: string; principalId: string; confirmedBy: string; }
export interface OwnershipPlan { deviceId: string; ownerPrincipalId: string | null; legacyProjectId?: string; status: 'owned' | 'confirmed' | 'pending'; confirmedBy?: string; }

/** Project membership is deliberately not an input to ownership migration. */
export function normalizeDevice(record: StoredDevice): DeviceRecord {
  const { projectId, ...device } = record.device;
  return { ...record, ...(projectId ? { legacyProjectId: projectId } : {}), device: assertContract<Device>('Device', { ...device, ownerPrincipalId: device.ownerPrincipalId ?? null }) };
}

export function ownershipPlan(records: StoredDevice[], principalIds: string[], confirmations: OwnershipConfirmation[]): OwnershipPlan[] {
  const byDevice = new Map<string, OwnershipConfirmation>();
  for (const confirmation of confirmations) {
    assertContract('ProtocolId', confirmation.deviceId); assertContract('ProtocolId', confirmation.principalId);
    if (typeof confirmation.confirmedBy !== 'string' || !confirmation.confirmedBy.trim() || confirmation.confirmedBy.length > 256) fail(400, 'ownership_evidence_required', 'validation', 'A confirmation must identify its administrator evidence.');
    if (byDevice.has(confirmation.deviceId) || !records.some(r => r.device.deviceId === confirmation.deviceId) || !principalIds.includes(confirmation.principalId)) fail(400, 'ownership_mapping_invalid', 'validation', 'Ownership mapping contains a duplicate, unknown device or unknown account.');
    byDevice.set(confirmation.deviceId, confirmation);
  }
  return records.map(raw => {
    const record = normalizeDevice(raw); const confirmation = byDevice.get(record.device.deviceId);
    if (confirmation && record.device.ownerPrincipalId && record.device.ownerPrincipalId !== confirmation.principalId) fail(409, 'ownership_transfer_forbidden', 'auth', 'Migration cannot transfer an owned device.');
    return { deviceId: record.device.deviceId, ownerPrincipalId: record.device.ownerPrincipalId ?? confirmation?.principalId ?? null, ...(record.legacyProjectId ? { legacyProjectId: record.legacyProjectId } : {}), status: record.device.ownerPrincipalId ? 'owned' : confirmation ? 'confirmed' : 'pending', ...(confirmation ? { confirmedBy: confirmation.confirmedBy } : {}) };
  });
}

export function applyOwnership(record: StoredDevice, plan: OwnershipPlan, confirmedAt: string): DeviceRecord {
  if (record.device.deviceId !== plan.deviceId) fail(400, 'ownership_mapping_invalid', 'validation', 'Mapping does not match device identity.');
  const normalized = normalizeDevice(record);
  return { ...normalized, device: { ...normalized.device, ownerPrincipalId: plan.ownerPrincipalId }, ...(plan.status === 'confirmed' ? { ownershipEvidence: { confirmedBy: plan.confirmedBy!, confirmedAt } } : {}) };
}
