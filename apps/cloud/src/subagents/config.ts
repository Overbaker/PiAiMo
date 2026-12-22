// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, parseJson } from '@aimo/contracts';
import type { ModelChoice, ModelRef, ThinkingLevel, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { WorkerServiceOptions } from './bridge.js';

export type WorkerTier = 'fast' | 'strong';
const workerTiers: readonly WorkerTier[] = ['fast', 'strong'];
/**
 * The service preset backing a routing tier: `tiers[tier]` when configured, else the preset named like the tier.
 * Undefined means the tier has no mapping and the caller applies its own default (service default model).
 */
export function workerTierPreset(policy: WorkerModelPolicy, tier: WorkerTier): { name: string; model: ModelChoice; thinkingLevel?: ThinkingLevel } | undefined {
  const name = policy.tiers?.[tier] ?? tier;
  const preset = Object.hasOwn(policy.presets ?? {}, name) ? policy.presets![name]! : undefined;
  return preset ? { name, ...preset } : undefined;
}

/** Token-limit fields of `limits` accepted for compatibility and ignored: worker usage is recorded and shown, never limited. */
export const DEPRECATED_TOKEN_LIMITS: ReadonlySet<string> = new Set(['runTokens', 'hardRunTokens', 'reservationTokens']);
let deprecationReported = false;
function warnDeprecatedLimits(fields: string[], path: string): void {
  if (deprecationReported) return;
  deprecationReported = true;
  console.warn(JSON.stringify({ event: 'worker_configuration_deprecated', path, fields: fields.sort(), notice: 'Token limits were removed; these fields are ignored. Remove them from the worker configuration.' }));
}

/** Explicit service configuration; model credentials stay in the existing Pi runtime. */
export function readWorkerConfiguration(path?: string): WorkerServiceOptions | undefined {
  if (!path) return undefined;
  const raw = parseJson<Record<string, unknown>>(readFileSync(path, 'utf8'));
  const allowedKeys = new Set(['allowed', 'aliases', 'fastModel', 'serviceFastModel', 'lockedModel', 'presets', 'tiers', 'thinkingByModel', 'revision', 'limits', 'responseModelRules', 'handoffIntegrityAccepted']);
  if (Object.keys(raw).some(key => !allowedKeys.has(key))) throw new Error('worker_configuration_field_invalid');
  if (!Array.isArray(raw.allowed) || !raw.allowed.length || raw.allowed.length > 64 || typeof raw.revision !== 'string' || !raw.revision) throw new Error('worker_configuration_invalid');
  const allowed = raw.allowed.map(value => assertContract<ModelRef>('WorkerModelRef', value));
  const choice = (value: unknown) => assertContract<WorkerModelPolicy['fastModel']>('WorkerModelChoice', value);
  const policy: WorkerModelPolicy = { allowed, revision: raw.revision };
  for (const key of ['fastModel', 'serviceFastModel', 'lockedModel'] as const) if (raw[key] !== undefined) policy[key] = choice(raw[key]);
  if (raw.aliases !== undefined) {
    if (!raw.aliases || typeof raw.aliases !== 'object' || Array.isArray(raw.aliases)) throw new Error('worker_aliases_invalid');
    policy.aliases = Object.fromEntries(Object.entries(raw.aliases).map(([key, value]) => [key, assertContract<ModelRef>('WorkerModelRef', value)]));
  }
  const level = (value: unknown): ThinkingLevel => {
    if (typeof value !== 'string' || !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value)) throw new Error('worker_thinking_invalid');
    return value as ThinkingLevel;
  };
  if (raw.thinkingByModel !== undefined) {
    if (!raw.thinkingByModel || typeof raw.thinkingByModel !== 'object' || Array.isArray(raw.thinkingByModel)) throw new Error('worker_thinking_invalid');
    policy.thinkingByModel = Object.fromEntries(Object.entries(raw.thinkingByModel).map(([key, value]) => [key, level(value)]));
  }
  if (raw.presets !== undefined) {
    if (!raw.presets || typeof raw.presets !== 'object' || Array.isArray(raw.presets)) throw new Error('worker_presets_invalid');
    policy.presets = Object.fromEntries(Object.entries(raw.presets).map(([key, value]) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('worker_preset_invalid');
      const preset = value as Record<string, unknown>;
      if (Object.keys(preset).some(field => !['model', 'thinkingLevel'].includes(field))) throw new Error('worker_preset_invalid');
      return [key, { model: choice(preset.model)!, ...(preset.thinkingLevel !== undefined ? { thinkingLevel: level(preset.thinkingLevel) } : {}) }];
    }));
  }
  if (raw.tiers !== undefined) {
    // Each tier names a configured preset; omitted tiers fall back to the preset of the same name.
    if (!raw.tiers || typeof raw.tiers !== 'object' || Array.isArray(raw.tiers)) throw new Error('worker_tiers_invalid');
    const tiers = raw.tiers as Record<string, unknown>;
    for (const [tier, preset] of Object.entries(tiers))
      if (!workerTiers.includes(tier as WorkerTier) || typeof preset !== 'string' || !Object.hasOwn(policy.presets ?? {}, preset)) throw new Error('worker_tiers_invalid');
    policy.tiers = { ...(tiers.fast !== undefined ? { fast: tiers.fast as string } : {}), ...(tiers.strong !== undefined ? { strong: tiers.strong as string } : {}) };
  }
  let limits: WorkerServiceOptions['limits'];
  if (raw.limits !== undefined) {
    if (!raw.limits || typeof raw.limits !== 'object' || Array.isArray(raw.limits)) throw new Error('worker_limits_invalid');
    const keys = new Set(['concurrent', 'perRun', 'perPrincipal', 'perProvider', 'queued', 'perRunQueued', 'queueTimeoutMs', 'taskTimeoutMs']);
    const accepted: Record<string, number> = {}, deprecated: string[] = [];
    for (const [key, value] of Object.entries(raw.limits as Record<string, unknown>)) {
      // Token limits were removed on 2026-09-24; existing configurations keep loading and the fields are ignored.
      if (DEPRECATED_TOKEN_LIMITS.has(key)) { deprecated.push(key); continue; }
      if (!keys.has(key) || !Number.isSafeInteger(value) || (value as number) < 1) throw new Error('worker_limits_invalid');
      accepted[key] = value as number;
    }
    if (deprecated.length) warnDeprecatedLimits(deprecated, path);
    limits = accepted as WorkerServiceOptions['limits'];
  }
  let responseModelRules: WorkerServiceOptions['responseModelRules'];
  if (raw.responseModelRules !== undefined) {
    if (!Array.isArray(raw.responseModelRules) || !raw.responseModelRules.length || raw.responseModelRules.length > 16) throw new Error('worker_response_model_rules_invalid');
    const providers = new Set<string>();
    responseModelRules = raw.responseModelRules.map(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('worker_response_model_rule_invalid');
      const rule = value as Record<string, unknown>;
      if (Object.keys(rule).some(key => !['provider', 'aliases'].includes(key)) || typeof rule.provider !== 'string' || !rule.provider || rule.provider.length > 128 || providers.has(rule.provider)) throw new Error('worker_response_model_rule_invalid');
      if (!allowed.some(model => model.provider === rule.provider)) throw new Error('worker_response_model_provider_not_allowed');
      providers.add(rule.provider);
      if (rule.aliases === undefined) return { provider: rule.provider };
      if (!rule.aliases || typeof rule.aliases !== 'object' || Array.isArray(rule.aliases) || Object.keys(rule.aliases).length > 64) throw new Error('worker_response_model_aliases_invalid');
      const aliases = Object.fromEntries(Object.entries(rule.aliases).map(([rawId, configuredId]) => {
        if (!rawId || rawId.length > 256 || typeof configuredId !== 'string' || !configuredId || configuredId.length > 256) throw new Error('worker_response_model_alias_invalid');
        if (!allowed.some(model => model.provider === rule.provider && model.id === configuredId)) throw new Error('worker_response_model_alias_not_allowed');
        return [rawId, configuredId];
      }));
      return { provider: rule.provider, aliases };
    });
  }
  // Set only after the handoff-integrity acceptance passed; it raises the default per-run limit from 4 to 6.
  if (raw.handoffIntegrityAccepted !== undefined && typeof raw.handoffIntegrityAccepted !== 'boolean') throw new Error('worker_handoff_integrity_invalid');
  return { policy, ...(limits ? { limits } : {}), ...(responseModelRules ? { responseModelRules } : {}), ...(raw.handoffIntegrityAccepted === true ? { handoffIntegrityAccepted: true } : {}) };
}
