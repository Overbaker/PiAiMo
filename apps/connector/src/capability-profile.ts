// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts/executor';
import type { CapabilityProfileSemantics, CapabilityProfileEvidence, HostRuntimeObservation } from '@aimo/contracts/executor';
import { contentHash } from './artifacts.js';
import { fileInputPolicies } from './file-policy.js';
import { policies } from './managed-output-policy.js';
import { array, text } from './reports.js';
import { field } from './generated/router-client.js';

export const CONNECTOR_POLICY_VERSION = 'aimo/connector-policy/v1';
export function catalogPolicyIdentity(): CapabilityProfileSemantics['policies'] {
  const digest = (rules: unknown) => contentHash(canonicalJson(rules));
  return {
    fileBinding: { id: 'aimo/file-binding/v1', ruleDigest: digest({ rules: fileInputPolicies, directoryInputs: false, literalPaths: false, sequences: false }) },
    managedOutput: { id: 'aimo/managed-output/v1', ruleDigest: digest({ rules: policies, path: 'aimo-managed-output', overwrite: false, sequenceOutputs: false, namePattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\\.(?:gh|3dm)$' }) },
    documentSave: { id: 'aimo/document-save/v1', ruleDigest: digest({ rules: policies.filter(rule => rule.name.includes('save_document')), emptyPath: 'in_place', nonemptyPath: 'managed_output', preferMerged: true }) },
  };
}

export interface ProfileContext { connectionEpoch: string; requestId: string; build: string; transportCapabilities: string[]; }
export function capabilityProfile(instance: Record<string, unknown> | undefined, status: Record<string, unknown>, protocol: number | undefined,
  runtime: HostRuntimeObservation | undefined, context: ProfileContext): CapabilityProfileEvidence {
  const targetKind = instance ? text(field(instance, 'kind')) as 'Rhino' | 'Grasshopper' : 'router';
  const lanes = instance ? array(field(instance, 'lanes')).filter(lane => field(lane, 'name') === 'AiMo.' + targetKind && field(lane, 'state') === 'Ready')
    .map(lane => ({ name: text(field(lane, 'name')), catalogHash: text(field(lane, 'catalogHash')) })) : [];
  const productVersion = text(field(instance, 'productVersion'));
  const host = instance ? { product: targetKind, ...(productVersion ? { productVersion } : {}), ...(runtime ? { runtime: runtime.runtime, runtimeVersion: runtime.runtimeVersion } : {}) } : {};
  const version = text(field(status, 'version')), features = field(status, 'features');
  const profile: CapabilityProfileSemantics = { schemaVersion: 'aimo/capability-profile/v1', targetKind, host,
    plugins: runtime?.assemblies ?? [], lanes, connector: { build: context.build, connectorPolicyVersion: CONNECTOR_POLICY_VERSION, transportCapabilities: context.transportCapabilities },
    router: { ...(protocol ? { protocol } : {}), ...(version ? { version } : {}), ...(features === undefined || Array.isArray(features) && features.every(value => typeof value === 'string') ? { features: features === undefined ? [] : features as string[] } : {}) },
    policies: catalogPolicyIdentity(), normalizerVersion: 1 };
  const hostInstanceId = field(instance, 'hostInstanceId'), processId = field(instance, 'processId'), processStartUtc = field(instance, 'processStartUtc');
  // The Router serializes a DateTimeOffset (`+00:00`); the contract and host-process observations use UTC `Z`.
  const bound = typeof processId === 'number' && processId > 0 && Number.isSafeInteger(processId) && typeof processStartUtc === 'string' && Number.isFinite(Date.parse(processStartUtc));
  const complete = !!protocol && !!version && profile.router.features !== undefined && (!instance || field(instance, 'state') === 'Ready' && bound && !!productVersion && !!runtime?.complete
    && runtime.assemblies.length > 0 && runtime.assemblies.every(value => !!value.moduleVersionId) && lanes.length > 0 && lanes.every(value => !!value.catalogHash));
  return { profile, complete, observedAt: new Date().toISOString(), connectionEpoch: context.connectionEpoch, requestId: context.requestId,
    ...(instance ? { hostInstanceId: String(hostInstanceId) } : {}), ...(bound ? { processId: Number(processId), processStartUtc: new Date(processStartUtc).toISOString() } : {}), ...(runtime ? { runtimeObservation: runtime } : {}) };
}
