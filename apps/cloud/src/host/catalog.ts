// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { catalogPolicyIdentity } from './catalog-policy.js';
import { createHash } from 'node:crypto';
import { canonicalJson, type CapabilityCatalog, type OperationCapability, type CapabilityProfileSemantics } from '@aimo/contracts';

export const CATALOG_SEMANTIC_FIELDS = [
  'operations', 'codeLanes', 'supportsHostContinuation', 'executableProfile',
] as const satisfies readonly (keyof CapabilityCatalog)[];

export const OPERATION_SEMANTIC_FIELDS = [
  'source', 'targetKind', 'scope', 'name', 'version', 'parameterSchema',
  'resultSchema', 'mutability', 'fileParameterPointers',
] as const satisfies readonly (keyof OperationCapability)[];

export type NormalizedOperation = Omit<
  Pick<OperationCapability, typeof OPERATION_SEMANTIC_FIELDS[number]>, 'mutability'
> & { mutability: NonNullable<OperationCapability['mutability']> | 'write' };

export type NormalizedCatalog = Omit<
  Pick<CapabilityCatalog, typeof CATALOG_SEMANTIC_FIELDS[number]>, 'operations'
> & { operations: NormalizedOperation[]; executableProfile?: CapabilityProfileSemantics };

export const HASH_SCHEMA_VERSION = 2;
export interface CapabilityProfile {
  semanticProfile?: CapabilityProfileSemantics;
  hostManifestFingerprint: string;
  connectorPolicyVersion: string;
  routerProtocol: string;
  routerFeatures: readonly string[];
}

export interface CachedCatalog {
  catalog: NormalizedCatalog;
  catalogHash: string;
}

function pick<T extends object, K extends keyof T>(value: T, fields: readonly K[]): Pick<T, K> {
  return Object.fromEntries(fields.filter(field => value[field] !== undefined)
    .map(field => [field, structuredClone(value[field])])) as Pick<T, K>;
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hash(value: unknown): string {
  return 'sha256:' + createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function normalizeLegacyCatalog(catalog: CapabilityCatalog): NormalizedCatalog {
  const normalized = pick(catalog, CATALOG_SEMANTIC_FIELDS.filter(field => field !== 'operations' && field !== 'executableProfile'));
  const operations = catalog.operations.map(operation => ({
    ...pick(operation, OPERATION_SEMANTIC_FIELDS),
    mutability: operation.mutability ?? 'write',
    fileParameterPointers: [...operation.fileParameterPointers].sort(),
  } satisfies NormalizedOperation));
  operations.sort((left, right) => compare(left.name, right.name) || compare(left.version, right.version)
    || compare(canonicalJson(left), canonicalJson(right)));
  return { ...normalized, operations, codeLanes: [...catalog.codeLanes].sort() };
}

export function normalizeCatalog(catalog: CapabilityCatalog): NormalizedCatalog {
  const normalized = normalizeLegacyCatalog(catalog);
  const operations = new Map<string, NormalizedOperation>();
  for (const operation of normalized.operations) {
    const key = canonicalJson([operation.source, operation.targetKind, operation.scope, operation.name, operation.version]);
    const previous = operations.get(key);
    if (previous && canonicalJson(previous) !== canonicalJson(operation)) throw new Error('Conflicting operation capabilities for ' + key);
    operations.set(key, operation);
  }
  return { ...normalized, operations: [...operations.values()], ...(catalog.executableProfile ? { executableProfile: normalizeProfile(catalog.executableProfile) } : {}) };
}

export function catalogHash(catalog: CapabilityCatalog, version = HASH_SCHEMA_VERSION): string {
  if (version === 1) return hash(normalizeLegacyCatalog(catalog));
  const normalized = normalizeCatalog(catalog);
  if (version !== HASH_SCHEMA_VERSION) throw new Error('Uninterpretable catalog hash schema.');
  return hash({ hashSchemaVersion: HASH_SCHEMA_VERSION, catalog: normalized, policies: catalogPolicyIdentity() });
}

export function normalizeProfile(value: CapabilityProfileSemantics): CapabilityProfileSemantics {
  const order = <T>(items: T[]) => items.sort((a, b) => compare(canonicalJson(a), canonicalJson(b)));
  return { schemaVersion: value.schemaVersion, targetKind: value.targetKind,
    host: pick(value.host, ['product', 'productVersion', 'runtime', 'runtimeVersion']),
    plugins: order(value.plugins.map(plugin => pick(plugin, ['name', 'version', 'moduleVersionId']))),
    lanes: order(value.lanes.map(lane => pick(lane, ['name', 'catalogHash']))),
    connector: { build: value.connector.build, connectorPolicyVersion: value.connector.connectorPolicyVersion, transportCapabilities: [...value.connector.transportCapabilities].sort() },
    router: { ...pick(value.router, ['protocol', 'version']), ...(value.router.features ? { features: [...value.router.features].sort() } : {}) },
    policies: { fileBinding: pick(value.policies.fileBinding, ['id', 'ruleDigest']), managedOutput: pick(value.policies.managedOutput, ['id', 'ruleDigest']), documentSave: pick(value.policies.documentSave, ['id', 'ruleDigest']) }, normalizerVersion: value.normalizerVersion };
}

export function capabilityProfileKey(profile: CapabilityProfile): string {
  if (profile.semanticProfile) return hash(normalizeProfile(profile.semanticProfile));
  return hash({
    hostManifestFingerprint: profile.hostManifestFingerprint,
    connectorPolicyVersion: profile.connectorPolicyVersion,
    routerProtocol: profile.routerProtocol,
    routerFeatures: [...profile.routerFeatures].sort(),
  });
}

export function isCompatible(snapshotCatalogHash: string, installedCatalogHash: string): boolean {
  return snapshotCatalogHash === installedCatalogHash;
}

export class CatalogCache {
  readonly #entries = new Map<string, CachedCatalog>();

  get(profileKey: string): CachedCatalog | undefined {
    const entry = this.#entries.get(profileKey);
    return entry === undefined ? undefined : structuredClone(entry);
  }

  put(profileKey: string, catalog: CapabilityCatalog): CatalogCache {
    const next = new CatalogCache();
    for (const [key, entry] of this.#entries) next.#entries.set(key, entry);
    const normalized = normalizeCatalog(catalog);
    next.#entries.set(profileKey, { catalog: normalized, catalogHash: catalogHash(catalog) });
    return next;
  }
}
