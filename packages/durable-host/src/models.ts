// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { workerModelRoles } from '@aimo/host-api';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { createModels, getSupportedThinkingLevels, isModelType } from '@earendil-works/pi-ai/models';
import type { CreateModelsOptions, MutableModels, Provider } from '@earendil-works/pi-ai/models';
import type { AnyModel, Api, ClassifierApi, ClassifierModel, ImageApi, ImageModel, Model, ModelAuth, ModelThinkingLevel } from '@earendil-works/pi-ai';
import type { ModelRef } from '@earendil-works/pi-durable';

export const modelRoles = ['parent', 'compaction', ...workerModelRoles, 'canvasPlanner', 'classifier', 'visualReview'] as const;
export type ModelRole = typeof modelRoles[number];
export interface ModelRoleConfig {
  readonly provider: string;
  readonly id: string;
  readonly thinkingLevel?: ModelThinkingLevel;
  readonly contextWindow?: number;
  readonly providerRouting?: { readonly sort: 'latency' };
}
export type ModelRolesConfig = Partial<Record<ModelRole, ModelRoleConfig>>;
export const shippedModelRoles = {
  parent: { provider: 'openai-codex', id: 'gpt-6-astra', thinkingLevel: 'high', contextWindow: 800000 },
  compaction: { provider: 'openai-codex', id: 'gpt-6-luna', thinkingLevel: 'medium' },
  classifier: { provider: 'openai-codex', id: 'gpt-6-luna' },
  visualReview: { provider: 'openai-codex', id: 'gpt-6-luna' },
} as const satisfies ModelRolesConfig;
const roleReferencePrefix = '\u0000aimo-model-role:';
const roleReference = (role: ModelRole, id: string, contextWindow: number) => roleReferencePrefix + JSON.stringify([role, id, contextWindow]);
function readRoleReference(id: string): { role: ModelRole; id: string; contextWindow: number } | undefined {
  if (!id.startsWith(roleReferencePrefix)) return;
  try {
    const [role, modelId, contextWindow] = JSON.parse(id.slice(roleReferencePrefix.length));
    if (modelRoles.includes(role) && typeof modelId === 'string' && Number.isSafeInteger(contextWindow) && contextWindow > 0) return { role, id: modelId, contextWindow };
  } catch {}
}

export type AimoModelDefinition = { id: string } & (Partial<Omit<Model<Api>, 'id' | 'provider'>>
  | Partial<Omit<ClassifierModel<ClassifierApi>, 'id' | 'provider'>> | Partial<Omit<ImageModel<ImageApi>, 'id' | 'provider'>>);
export interface AimoModelsConfig {
  readonly models?: ModelRolesConfig;
  readonly providers: Record<string, {
    readonly baseUrl?: string;
    readonly api?: string;
    readonly apiKey?: string;
    readonly headers?: Record<string, string>;
    readonly models?: readonly AimoModelDefinition[];
  }>;
}
export interface ModelResolution {
  readonly role: ModelRole;
  readonly provider: string;
  readonly id: string;
  readonly configRevision: string;
}
export interface ResolvedModelRole extends ModelResolution {
  readonly model: ModelRef;
  readonly thinkingLevel?: ModelThinkingLevel;
  readonly contextWindow: number;
  readonly type: 'chat' | 'classifier';
  readonly providerRouting?: { readonly sort: 'latency' };
}
export interface ModelRoleHealth { available: boolean; reason?: string; resolution?: ModelResolution; authType?: 'api_key' | 'oauth'; }
export interface DurableModels {
  readonly models: MutableModels;
  readonly registry: MutableModels;
  readonly parent: ResolvedModelRole;
  readonly compaction: ResolvedModelRole;
  readonly configRevision: string;
  readonly roles: Partial<Record<ModelRole, ResolvedModelRole>>;
  readonly health: Record<ModelRole, ModelRoleHealth>;
  resolve(role: ModelRole): ResolvedModelRole;
}
export interface BuildModelsOptions extends CreateModelsOptions {
  readonly provider?: Provider;
  readonly providers?: readonly Provider[];
  readonly registry?: MutableModels;
  readonly roles?: ModelRolesConfig;
  readonly resolveAuth?: (signal: AbortSignal, provider: string) => Promise<ModelAuth | undefined>;
}
const required = (role: ModelRole) => role === 'parent' || role === 'compaction';
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
export function parseModelRoles(value: unknown): ModelRolesConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('models must be an object');
  const roles = value as Record<string, unknown>;
  if (Object.keys(roles).some(role => !modelRoles.includes(role as ModelRole))) throw new Error('Unknown model role');
  for (const entry of Object.values(roles)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const choice = entry as Record<string, unknown>;
    if (choice.providerRouting === undefined) continue;
    const routing = choice.providerRouting;
    if (choice.provider !== 'openrouter' || !routing || typeof routing !== 'object' || Array.isArray(routing)
      || Object.keys(routing).length !== 1 || (routing as Record<string, unknown>).sort !== 'latency') throw new Error('model_provider_routing_invalid');
  }
  return roles as ModelRolesConfig;
}

export function buildModels(config: AimoModelsConfig, options: BuildModelsOptions = {}): DurableModels {
  const models = options.registry ?? createModels(options);
  const providers = [...builtinProviders(), ...options.providers ?? [], ...options.provider ? [options.provider] : []];
  const registry = new Map(providers.map(provider => [provider.id, provider]));
  for (const provider of registry.values()) if (!models.getProvider(provider.id)) models.setProvider(provider);
  for (const [id, configured] of Object.entries(config.providers)) {
    const current = models.getProvider(id);
    const template = current ?? providers.find(provider => provider.getModels().some(model => model.api === configured.api));
    if (!template) continue;
    const baseline = current?.getAllModels?.() ?? current?.getModels() ?? [];
    const entries: AnyModel[] = [...baseline];
    const seen = new Set<string>();
    for (const override of configured.models ?? []) {
      const key = `${override.type ?? 'chat'}:${override.id}`;
      if (seen.has(key)) throw new Error(`Duplicate model configuration: ${id}/${override.id}`);
      seen.add(key);
      const original = baseline.find(model => model.id === override.id && (model.type ?? 'chat') === (override.type ?? 'chat'));
      const entry = { ...original, ...override, id: override.id, provider: id, name: override.name ?? original?.name ?? override.id,
        api: override.api ?? configured.api ?? original?.api, baseUrl: override.baseUrl ?? configured.baseUrl ?? original?.baseUrl ?? template.baseUrl,
        headers: { ...configured.headers, ...original?.headers, ...override.headers } } as AnyModel;
      const index = entries.findIndex(model => model.id === entry.id && (model.type ?? 'chat') === (entry.type ?? 'chat'));
      if (index >= 0) entries[index] = entry; else entries.push(entry);
    }
    const effective = entries.map(model => ({ ...model, api: configured.models?.find(entry => entry.id === model.id && (entry.type ?? 'chat') === (model.type ?? 'chat'))?.api ?? configured.api ?? model.api, baseUrl: configured.models?.find(entry => entry.id === model.id && (entry.type ?? 'chat') === (model.type ?? 'chat'))?.baseUrl ?? configured.baseUrl ?? model.baseUrl,
      headers: { ...configured.headers, ...model.headers } })) as AnyModel[];
    const auth = options.resolveAuth ? { apiKey: { name: 'AiMo configured model authentication',
      async resolve({ signal }: { signal: AbortSignal }) { const auth = await options.resolveAuth!(signal, id); return auth ? { auth, env: {} } : undefined; } } }
      : configured.apiKey ? { apiKey: { name: 'AiMo configured API key', async resolve() {
        const apiKey = process.env[configured.apiKey!] ?? configured.apiKey!;
        return { auth: { apiKey }, env: {} };
      } } } : current?.auth ?? template.auth;
    models.setProvider({ ...template, id, name: current?.name ?? id, auth,
      getModels: () => effective.filter(model => isModelType(model, 'chat')) as Model<Api>[], getAllModels: () => effective });
  }
  const configured: ModelRolesConfig = { ...shippedModelRoles, ...config.models, ...options.roles };
  if (config.models !== undefined) parseModelRoles(config.models);
  if (options.roles !== undefined) parseModelRoles(options.roles);
  const configRevision = 'sha256:' + createHash('sha256').update(JSON.stringify(canonical({ providers: config.providers, models: configured }))).digest('hex');
  const roles: Partial<Record<ModelRole, ResolvedModelRole>> = {};
  const health = {} as Record<ModelRole, ModelRoleHealth>;
  for (const role of modelRoles) {
    const choice = configured[role];
    try {
      if (!choice) throw new Error('model_role_missing');
      const entry = choice as unknown as Record<string, unknown>;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some(key => !['provider', 'id', 'thinkingLevel', 'contextWindow', 'providerRouting'].includes(key))
        || typeof entry.provider !== 'string' || !entry.provider.trim() || typeof entry.id !== 'string' || !entry.id.trim()
        || entry.thinkingLevel !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(entry.thinkingLevel))
        || entry.contextWindow !== undefined && (!Number.isSafeInteger(entry.contextWindow) || Number(entry.contextWindow) < 1)) throw new Error('model_role_invalid');
      const source = role === 'classifier' ? models.getModelOfType('classifier', choice.provider, choice.id) ?? models.getModel(choice.provider, choice.id)
        : models.getModel(choice.provider, choice.id);
      if (!source) throw new Error('model_unavailable');
      const contextWindow = choice.contextWindow ?? source.contextWindow;
      const model = { ...source, contextWindow };
      if (isModelType(model, 'classifier') && !models.getProvider(choice.provider)?.classify) throw new Error('model_api_unsupported');
      const provider = registry.get(choice.provider);
      const known = provider?.getAllModels?.() ?? provider?.getModels();
      if (provider && known?.length && !known.some(entry => entry.api === model.api)) throw new Error('model_api_unsupported');
      if (!model.baseUrl || !model.api || !model.input?.includes('text') || !model.cost
        || !Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1
        || isModelType(model, 'chat') && (!Number.isSafeInteger(model.maxTokens) || model.maxTokens < 1 || model.maxTokens > model.contextWindow)
        || !['input', 'output', 'cacheRead', 'cacheWrite'].every(key => Number.isFinite(model.cost[key as keyof typeof model.cost]) && Number(model.cost[key as keyof typeof model.cost]) >= 0)) throw new Error('model_metadata_invalid');
      if (role === 'visualReview' && !model.input.includes('image')) throw new Error('model_image_input_required');
      if (isModelType(model, 'chat') && contextWindow < model.maxTokens) throw new Error('model_context_window_invalid');
      if (choice.thinkingLevel !== undefined && (!isModelType(model, 'chat') || !getSupportedThinkingLevels(model).includes(choice.thinkingLevel))) throw new Error('model_thinking_level_unsupported');
      const resolution = { role, provider: choice.provider, id: choice.id, configRevision };
      roles[role] = { ...resolution, model: { provider: choice.provider, modelId: roleReference(role, choice.id, contextWindow) }, contextWindow,
        type: isModelType(model, 'classifier') ? 'classifier' : 'chat', ...(choice.providerRouting ? { providerRouting: { ...choice.providerRouting } } : {}), ...(choice.thinkingLevel === undefined ? {} : { thinkingLevel: choice.thinkingLevel }) };
      health[role] = { available: false, reason: 'authentication_unchecked', resolution };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'model_configuration_invalid';
      health[role] = { available: false, reason, ...(choice ? { resolution: { role, provider: choice.provider, id: choice.id, configRevision } } : {}) };
      if (required(role)) throw new Error(`Required model role ${role}: ${reason}`);
    }
  }
  const scoped = (type: 'chat' | 'classifier', provider: string, id: string) => {
    const reference = readRoleReference(id);
    const source = type === 'classifier' ? models.getModelOfType('classifier', provider, reference?.id ?? id) : models.getModel(provider, reference?.id ?? id);
    if (!source) return;
    const parent = roles.parent;
    const contextWindow = reference?.contextWindow ?? (type === 'chat' && parent?.provider === provider && parent.id === id ? parent.contextWindow : source.contextWindow);
    if (!Number.isSafeInteger(contextWindow) || contextWindow < 1 || isModelType(source, 'chat') && contextWindow < source.maxTokens) return;
    return { ...source, contextWindow };
  };
  const executionModels = new Proxy(models, { get(target, key) {
    if (key === 'getModel') return (provider: string, id: string) => scoped('chat', provider, id);
    if (key === 'getModelOfType') return (type: 'chat' | 'classifier' | 'image', provider: string, id: string) => type === 'image'
      ? target.getModelOfType(type, provider, id) : scoped(type, provider, id);
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  return { models: executionModels, registry: models, parent: roles.parent!, compaction: roles.compaction!, configRevision, roles, health,
    resolve(role) { const resolved = roles[role]; if (!resolved || !health[role].available) throw new Error(`Model role unavailable: ${role} (${health[role].reason})`); return resolved; } };
}

export async function validateModels(configuration: DurableModels, signal = AbortSignal.timeout(30_000)): Promise<void> {
  for (const role of modelRoles) {
    const resolved = configuration.roles[role];
    if (!resolved) continue;
    try {
      const auth = await configuration.models.checkAuth(resolved.provider, { signal });
      if (!auth || !['api_key', 'oauth'].includes(auth.type)) throw new Error('model_auth_unavailable');
      configuration.health[role] = { available: true, resolution: { role, provider: resolved.provider, id: resolved.id, configRevision: resolved.configRevision }, authType: auth.type };
    } catch {
      const reason = signal.aborted ? 'model_auth_aborted' : 'model_auth_unavailable';
      configuration.health[role] = { available: false, reason, resolution: { role, provider: resolved.provider, id: resolved.id, configRevision: resolved.configRevision } };
      if (required(role)) throw new Error(`Required model role ${role}: ${reason}`);
      delete configuration.roles[role];
    }
  }
}
