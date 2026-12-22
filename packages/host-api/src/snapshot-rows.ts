// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CreatedTargetsDocument, ScopeDocument, SnapshotDocument } from './documents.js';
import type { SnapshotOperation, SnapshotPage } from './services.js';
import { mergeObservedTargets, type ObservedTarget } from './targets.js';

/** Mount point of the current host snapshot's pages; it does not change with the snapshot identifier. */
export const HOST_PAGE_ROOT = '/aimo/host/current';
/** A host page path recorded under a snapshot-specific root, as the model reads it through the stable mount. */
export function currentHostPath(path: string): string {
  return path.replace(/^\/aimo\/host\/[a-zA-Z0-9_-]{1,200}(?=\/|$)/, HOST_PAGE_ROOT);
}
export const SNAPSHOT_ROWS_PATH = '/aimo/conversation/aimo.host_snapshot.jsonl';
export const CREATED_TARGETS_PATH = '/aimo/conversation/created-targets.json';

export interface SnapshotRowsInput {
  snapshot: SnapshotDocument;
  targets: readonly ObservedTarget[];
  createdTargets: CreatedTargetsDocument;
  scope: ScopeDocument;
  operationIndex: readonly SnapshotOperation[];
  offlineDeviceIds: readonly string[];
  pagePaths: readonly string[];
}

const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;

export function snapshotRowJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => compare(left, right)));
  });
}

export function conversationSnapshotRows(input: SnapshotRowsInput): { rows: string[]; targetCount: number } {
  // Scope-independent order: a scope decision must leave these rows byte-identical (roles are in aimo.scope).
  const targets = mergeObservedTargets(input.targets, input.createdTargets.targets).sort((left, right) =>
    compare(left.deviceId, right.deviceId) || compare(left.host, right.host) ||
    compare(left.displayName, right.displayName) || compare(left.documentId, right.documentId) || compare(left.targetRef, right.targetRef));
  return { targetCount: targets.length, rows: [
    ...targets.map(target => snapshotRowJson({
      // No role or generation here: both change during a conversation, and any change re-sends the whole section.
      // Roles are in the aimo.scope section; writes need no generation.
      targetRef: target.targetRef, incarnation: target.incarnation,
      availability: input.offlineDeviceIds.includes(target.deviceId) ? 'offline' : 'online',
      deviceId: target.deviceId, host: target.host,
      documentId: target.documentId, displayName: target.displayName, profileKey: target.profileKey,
    })),
    snapshotRowJson({ snapshotId: input.snapshot.snapshotId, contentHash: input.snapshot.contentHash, schemaVersion: input.snapshot.schemaVersion }),
    ...input.operationIndex.map(operation => snapshotRowJson({ ...operation, schemaRef: currentHostPath(operation.schemaRef) })),
    snapshotRowJson({ page: CREATED_TARGETS_PATH }),
    ...input.snapshot.catalogs.map(catalog => snapshotRowJson(catalog)).sort(compare),
    ...[...new Set([...targets.map(target => target.deviceId), ...input.offlineDeviceIds])].sort(compare)
      .map(deviceId => snapshotRowJson({ deviceId, availability: input.offlineDeviceIds.includes(deviceId) ? 'offline' : 'online' })),
    ...[...input.pagePaths].map(currentHostPath).sort(compare).map(page => snapshotRowJson({ page })),
  ] };
}

export function conversationSnapshotPage(input: SnapshotRowsInput): SnapshotPage {
  return { path: SNAPSHOT_ROWS_PATH, content: conversationSnapshotRows(input).rows.join('\n') + '\n' };
}
