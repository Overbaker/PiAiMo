// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type AssetRef, type Json, type ModelingInput, type ModuleManifest } from './contracts.js';
import { validateFrame } from './coordinates.js';

export function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') { requireThat(Number.isFinite(value), 'invalid_number'); return JSON.stringify(value); }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  requireThat(typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype, 'invalid_json');
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().map(key => JSON.stringify(key) + ':' + canonical(obj[key])).join(',') + '}';
}
export function snapshot<T>(value: T): T {
  const copy = JSON.parse(canonical(value)) as T;
  const freeze = (node: unknown): void => {
    if (node && typeof node === 'object') { Object.values(node).forEach(freeze); Object.freeze(node); }
  };
  freeze(copy); return copy;
}
export function nonempty(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }
export function validateAsset(asset: AssetRef): void {
  requireThat(asset && nonempty(asset.id) && nonempty(asset.version) && /^sha256:[a-f0-9]{64}$/.test(asset.hash), 'invalid_asset');
  requireThat(nonempty(asset.mediaType) && nonempty(asset.representation), 'invalid_asset');
  requireThat(Number.isSafeInteger(asset.bytes) && asset.bytes >= 0 && Array.isArray(asset.sourceRefs) && asset.sourceRefs.every(nonempty), 'invalid_asset');
  validateFrame(asset.frame);
}
export function validateManifest(m: ModuleManifest): void {
  requireThat(m && nonempty(m.id) && nonempty(m.version) && nonempty(m.implementation), 'invalid_manifest');
  requireThat(m.protocol === 'hybrid-module/v1', 'protocol_unsupported');
  requireThat(['shape.generate','shape.decompose','shape.parameterize','shape.fit.geometry','shape.fit.program','shape.evaluate','shape.realize'].includes(m.capability), 'invalid_capability');
  requireThat(nonempty(m.inputSchema) && nonempty(m.outputSchema), 'invalid_schema');
  for (const values of [m.representations, m.units, m.topologies, m.derivatives]) requireThat(Array.isArray(values) && values.length > 0 && values.every(nonempty), 'invalid_manifest');
  requireThat(m.units.every(x => ['m','cm','mm'].includes(x)) && m.topologies.every(x => ['open-shell','closed-solid','independent-parts'].includes(x)), 'invalid_manifest');
  requireThat(m.derivatives.every(x => ['analytic','autodiff','finite_difference','none'].includes(x)), 'invalid_manifest');
  requireThat(m.resources && ['cpu','gpu','remote'].includes(m.resources.kind) && Number.isSafeInteger(m.resources.maxConcurrent) && m.resources.maxConcurrent > 0, 'invalid_resources');
}
export function validateInput(input: ModelingInput, m: ModuleManifest): void {
  requireThat(input && input.schema === m.inputSchema, 'input_schema_mismatch');
  requireThat(m.representations.includes(input.representation), 'representation_unsupported');
  requireThat(m.units.includes(input.unit), 'unit_unsupported');
  requireThat(m.topologies.includes(input.topology), 'topology_unsupported');
  requireThat(m.derivatives.includes(input.derivative), 'derivative_unsupported');
  requireThat([input.baselineRevision,input.intentRevision,input.interfaceRevision,input.evaluationProfile].every(nonempty), 'missing_revision');
  requireThat(Array.isArray(input.partIds) && input.partIds.every(nonempty) && new Set(input.partIds).size === input.partIds.length, 'invalid_parts');
  requireThat(Array.isArray(input.assets), 'invalid_assets'); input.assets.forEach(validateAsset);
  requireThat(canonical(input.payload).length <= 262144, 'payload_too_large');
}
export function object(value: Json): Record<string, Json> {
  requireThat(value !== null && !Array.isArray(value) && typeof value === 'object', 'object_required'); return value;
}
