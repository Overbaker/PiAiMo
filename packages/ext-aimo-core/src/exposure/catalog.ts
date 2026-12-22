// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecuteInput, HostSnapshot, SnapshotOperation } from '@aimo/host-api';
import { Type, currentHostPath } from '@aimo/host-api';
import { schemaToType } from '@earendil-works/pi-codemode';

export interface ExposureSettings {
  readonly version: number;
  readonly deferred: readonly string[];
}
export const defaultExposure: ExposureSettings = { version: 1, deferred: [] };
export const OperationTargetSchema = Type.Object({
  targetRef: Type.String({ minLength: 1 }), profileKey: Type.String({ minLength: 1 }),
  catalogHash: Type.String({ minLength: 1 }), hashSchemaVersion: Type.Optional(Type.Integer({ minimum: 1, maximum: 2 })), exposureVersion: Type.Integer({ minimum: 1 }),
}, { additionalProperties: false });
export interface OperationTarget {
  targetRef: string;
  profileKey: string;
  catalogHash: string;
  hashSchemaVersion?: number;
  exposureVersion: number;
}
export const OperationArgumentsSchema = Type.Object({
  parameters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  expectedGeneration: Type.Optional(Type.Integer({ minimum: 0 })), afterReceipt: Type.Optional(Type.String({ minLength: 1 })),
  managedOutput: Type.Optional(Type.Object({ name: Type.String({ minLength: 1 }) }, { additionalProperties: false })),
}, { additionalProperties: false });
export type OperationArguments = Omit<Extract<ExecuteInput['call'], { kind: 'operation' }>, 'kind' | 'name' | 'version'>;
export interface ExposedOperation {
  operationId: string;
  profileKey: string;
  catalogHash: string;
  hashSchemaVersion?: number;
  exposureVersion: number;
  tier: 'deferred' | 'codemode-only';
  name: string;
  version: string;
  source: string;
  targetKind: string;
  scope: string;
  mutability: string;
  schemaRef: string;
  description?: string;
  declaration: string;
  targets: OperationTarget[];
}

export function operationId(operation: { source: string; targetKind: string; scope: string; name: string; version: string }): string {
  return `${operation.source}/${operation.targetKind}/${operation.scope}/${operation.name}@${operation.version}`;
}

function catalogOperation(snapshot: HostSnapshot, entry: SnapshotOperation): Record<string, unknown> {
  const [path] = entry.schemaRef.split('#');
  const page = snapshot.pages.find(page => page.path === path);
  if (!page) throw new Error('catalog_reload_required: committed operation schema is missing');
  const operation = JSON.parse(page.content) as Record<string, unknown>;
  if (operation.name !== entry.name || operation.version !== entry.version || operation.scope !== entry.scope
    || operation.source !== entry.lane || typeof operation.targetKind !== 'string' || !operation.targetKind) {
    throw new Error('catalog_reload_required: committed operation identity is inconsistent');
  }
  return operation;
}

export function projectExposure(snapshot: HostSnapshot, settings: ExposureSettings = defaultExposure): ExposedOperation[] {
  const deferred = new Set(settings.deferred);
  return snapshot.operationIndex.map(entry => {
    const catalog = snapshot.document.catalogs.find(catalog => catalog.profileKey === entry.profileKey);
    const catalogHash = catalog?.catalogHash;
    const hashSchemaVersion = catalog?.hashSchemaVersion ?? 1;
    if (!catalogHash) throw new Error('catalog_reload_required: committed catalog hash is missing');
    const operation = catalogOperation(snapshot, entry);
    const source = String(operation.source), targetKind = String(operation.targetKind);
    const id = operationId({ ...entry, source, targetKind });
    const parameters = schemaToType((operation.parameterSchema ?? {}) as Record<string, unknown>);
    const result = schemaToType((operation.resultSchema ?? {}) as Record<string, unknown>);
    return {
      operationId: id, profileKey: entry.profileKey, catalogHash, hashSchemaVersion, exposureVersion: settings.version,
      tier: deferred.has(id) ? 'deferred' as const : 'codemode-only' as const,
      name: entry.name, version: entry.version, source, targetKind, scope: entry.scope, mutability: entry.mutability,
      schemaRef: currentHostPath(entry.schemaRef), ...(entry.description ? { description: entry.description } : {}),
      declaration: `// ${id}\nargs: { parameters: ${parameters}; expectedGeneration?: number; afterReceipt?: string; managedOutput?: { name: string } };\nreceiptResult: ${result};`,
      targets: snapshot.targets.filter(target => target.profileKey === entry.profileKey).map(target => ({
        targetRef: target.targetRef, profileKey: entry.profileKey, catalogHash, hashSchemaVersion, exposureVersion: settings.version,
      })),
    };
  }).sort((a, b) => a.operationId.localeCompare(b.operationId) || a.profileKey.localeCompare(b.profileKey));
}

export function searchExposure(projection: readonly ExposedOperation[], query: string, limit = 20, deferred = false): ExposedOperation[] {
  if (typeof query !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('schema_invalid: search limit must be between 1 and 20');
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return projection.filter(operation => (!deferred || operation.tier === 'deferred')
    && words.every(word => `${operation.operationId} ${operation.description ?? ''}`.toLowerCase().includes(word))).slice(0, limit);
}

export function operationInput(projection: readonly ExposedOperation[], id: string, target: OperationTarget, args: OperationArguments): ExecuteInput {
  const selected = projection.find(operation => operation.operationId === id && operation.profileKey === target.profileKey
    && operation.catalogHash === target.catalogHash && (operation.hashSchemaVersion ?? 1) === (target.hashSchemaVersion ?? 1) && operation.exposureVersion === target.exposureVersion);
  if (!selected) throw new Error('catalog_reload_required: operation selection changed; search the committed catalog again');
  // L0 resolves and authorizes targetRef, including targets created by receipts after the snapshot.
  return { targetRef: target.targetRef, call: { ...args, kind: 'operation', name: selected.name, version: selected.version } };
}
