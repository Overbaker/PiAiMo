// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { CapabilityCatalog, CapabilityProfileEvidence, TargetAddress } from '@aimo/contracts';
import { catalogHash, normalizeCatalog, capabilityProfileKey, type NormalizedCatalog } from './catalog.js';
import { catalogPolicyIdentity } from './catalog-policy.js';
import { hostCatalogIdentity, instanceCapabilityProfile } from './instance-catalog.js';

export function profileEvidence(target: TargetAddress, profiles?: CapabilityProfileEvidence[]): CapabilityProfileEvidence | undefined {
  const identity = hostCatalogIdentity(target);
  return profiles?.find(value => value.profile.targetKind === (identity.targetKind ?? 'router')
    && (identity.host === 'router' ? value.hostInstanceId === undefined : value.hostInstanceId === identity.host));
}

export function eligibleProfile(target: TargetAddress, evidence: CapabilityProfileEvidence | undefined, epoch: string | undefined, observedAfter?: string | null): evidence is CapabilityProfileEvidence {
  if (!observedAfter || !evidence?.complete || !epoch || evidence.connectionEpoch !== epoch || !evidence.requestId || !evidence.observedAt) return false;
  const begun = Date.parse(observedAfter), observed = Date.parse(evidence.observedAt);
  if (!Number.isFinite(begun) || !Number.isFinite(observed) || observed < begun) return false;
  const identity = hostCatalogIdentity(target), profile = evidence.profile;
  if (profile.schemaVersion !== 'aimo/capability-profile/v1' || profile.normalizerVersion !== 1
    || profile.targetKind !== (identity.targetKind ?? 'router') || !profile.router.protocol || !profile.router.version || !profile.router.features
    || canonicalJson(profile.policies) !== canonicalJson(catalogPolicyIdentity())) return false;
  if (identity.host === 'router') return evidence.hostInstanceId === undefined;
  const runtime = evidence.runtimeObservation;
  return evidence.hostInstanceId === identity.host && !!evidence.processId && !!evidence.processStartUtc && !!profile.host.product
    && !!profile.host.productVersion && !!profile.host.runtime && !!profile.host.runtimeVersion && !!runtime?.complete
    && Number.isFinite(Date.parse(runtime.observedAt)) && Date.parse(runtime.observedAt) >= begun && Date.parse(runtime.observedAt) <= observed
    && runtime.hostInstanceId === identity.host && runtime.runtime === profile.host.runtime && runtime.runtimeVersion === profile.host.runtimeVersion
    && canonicalJson(runtime.assemblies.map(value => canonicalJson(value)).sort()) === canonicalJson(profile.plugins.map(value => canonicalJson(value)).sort())
    && profile.plugins.length > 0 && profile.plugins.every(value => !!value.moduleVersionId && value.moduleVersionId !== '00000000-0000-0000-0000-000000000000')
    && profile.lanes.length > 0 && profile.lanes.every(value => !!value.catalogHash);
}

export function evidenceKey(target: TargetAddress, catalog: CapabilityCatalog, evidence: CapabilityProfileEvidence): string {
  return capabilityProfileKey(instanceCapabilityProfile(target, catalog, '', evidence));
}

export class ProfileCatalogCache {
  readonly #tenants = new Map<string, Map<string, NormalizedCatalog>>();
  readonly #disabled = new Map<string, Set<string>>();
  readonly #flights = new Map<string, Promise<NormalizedCatalog | undefined>>();
  isDisabled(tenant: string, key: string): boolean { return this.#disabled.get(tenant)?.has(key) === true; }
  get(tenant: string, key: string): NormalizedCatalog | undefined {
    const entries = this.#tenants.get(tenant), value = entries?.get(key);
    if (!value || this.#disabled.get(tenant)?.has(key)) return undefined;
    entries!.delete(key); entries!.set(key, value);
    return structuredClone(value);
  }
  #disable(tenant: string, key: string): void {
    this.#tenants.get(tenant)?.delete(key);
    let disabled = this.#disabled.get(tenant);
    if (!disabled) { disabled = new Set(); this.#disabled.set(tenant, disabled); }
    disabled.add(key);
  }
  #normalize(tenant: string, key: string, catalog: CapabilityCatalog): NormalizedCatalog {
    try { return normalizeCatalog(catalog); }
    catch (error) { if (this.#tenants.get(tenant)?.has(key)) this.#disable(tenant, key); throw error; }
  }
  #check(tenant: string, key: string, normalized: NormalizedCatalog): boolean {
    if (this.#disabled.get(tenant)?.has(key)) return false;
    const previous = this.#tenants.get(tenant)?.get(key);
    if (previous && canonicalJson(previous) !== canonicalJson(normalized)) { this.#disable(tenant, key); return false; }
    return true;
  }
  observe(tenant: string, key: string, catalog: CapabilityCatalog): void {
    this.#check(tenant, key, this.#normalize(tenant, key, catalog));
  }
  put(tenant: string, key: string, catalog: CapabilityCatalog): NormalizedCatalog | undefined {
    if (catalog.completeness !== 'complete' || this.#disabled.get(tenant)?.has(key)) return undefined;
    const normalized = this.#normalize(tenant, key, catalog);
    if (!this.#check(tenant, key, normalized)) return undefined;
    let entries = this.#tenants.get(tenant);
    if (!entries) { entries = new Map(); this.#tenants.set(tenant, entries); }
    entries.delete(key); entries.set(key, normalized);
    if (entries.size > 128) entries.delete(entries.keys().next().value!);
    return structuredClone(normalized);
  }
  async load(tenant: string, key: string, fetch: () => Promise<CapabilityCatalog>): Promise<NormalizedCatalog | undefined> {
    const cached = this.get(tenant, key);
    if (cached) return cached;
    const flightKey = canonicalJson([tenant, key]);
    const previous = this.#flights.get(flightKey);
    if (previous) return structuredClone(await previous);
    const flight = fetch().then(catalog => this.put(tenant, key, catalog));
    this.#flights.set(flightKey, flight);
    try { return structuredClone(await flight); }
    finally { if (this.#flights.get(flightKey) === flight) this.#flights.delete(flightKey); }
  }
}

export function attachCatalog(value: NormalizedCatalog, live: CapabilityCatalog, evidence: CapabilityProfileEvidence): CapabilityCatalog {
  const catalog: CapabilityCatalog = { ...live, ...structuredClone(value),
    operations: value.operations.map(operation => ({ ...structuredClone(operation), description: '', mutability: operation.mutability === 'write' ? undefined : operation.mutability })),
    completeness: 'complete', runtimeEnvironments: evidence.runtimeObservation ? [structuredClone(evidence.runtimeObservation)] : [] };
  catalog.catalogHash = catalogHash(catalog);
  return catalog;
}
