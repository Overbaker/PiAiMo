// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { WorkerModelCatalog, WorkerModelChoice, WorkerModelRef, WorkerRunConfig } from '@aimo/contracts';
import type { DurableModels } from '@aimo/durable-host';
import { workerModelRoles, type WorkerModelRole } from '@aimo/host-api';
import { fail } from '../store.js';

const key = (model: WorkerModelRef) => `${model.provider}/${model.id}`;
export function durableWorkerCatalog(models: DurableModels): WorkerModelCatalog {
  const available = workerModelRoles.flatMap(role => {
    const model = models.roles[role];
    return model && models.health[role]?.available ? [{ provider: model.provider, id: model.id }] : [];
  });
  const unique = [...new Map(available.map(model => [key(model), model])).values()];
  return { enabled: unique.length > 0, models: unique, ...(unique[0] ? { defaultModel: unique[0] } : {}) };
}

/** Freeze the server-validated selection; an empty allowlist intentionally disables delegation. */
export function freezeWorkerConfig(catalog: WorkerModelCatalog, requested?: WorkerRunConfig): WorkerRunConfig {
  const available = new Map(catalog.models.map(model => [key(model), model]));
  const allowed = requested?.allowedModels ?? catalog.models;
  if (allowed.some(model => !available.has(key(model)))) fail(400, 'worker_model_unavailable', 'validation', 'Selected worker model is not configured and available in this runtime.');
  const selection = [...new Map(allowed.map(model => [key(model), model])).values()];
  const resolve = (choice: WorkerModelChoice | undefined) => {
    if (choice === undefined) return undefined;
    const found = selection.find(model => typeof choice === 'string' ? key(model) === choice : key(model) === key(choice));
    if (!found) fail(400, 'worker_model_unavailable', 'validation', 'Worker model override must belong to the selected available models.');
    return found;
  };
  const fastModel = resolve(requested?.fastModel), lockedModel = resolve(requested?.lockedModel);
  return { allowedModels: selection.map(model => ({ ...model })), ...(fastModel ? { fastModel: { ...fastModel } } : {}), ...(lockedModel ? { lockedModel: { ...lockedModel } } : {}) };
}

export function selectedWorkerRole(models: DurableModels, requested: WorkerModelRole, config?: WorkerRunConfig): WorkerModelRole | undefined {
  const roles = workerModelRoles.filter(role => models.roles[role] && models.health[role]?.available);
  const matching = (choice: WorkerModelChoice, role: WorkerModelRole) => {
    const model = models.roles[role]!;
    return typeof choice === 'string' ? key(model) === choice : key(model) === key(choice);
  };
  const allowed = roles.filter(role => config?.allowedModels === undefined || config.allowedModels.some(model => matching(model, role)));
  if (config?.lockedModel) return allowed.find(role => matching(config.lockedModel!, role));
  if (requested === 'workerFast' && config?.fastModel) return allowed.find(role => matching(config.fastModel!, role));
  if (allowed.includes(requested)) return requested;
  // Generic worker tiers follow the user's first selected model; explicit roles never escape the allowlist.
  if (requested === 'workerFast' || requested === 'workerStrong') return config?.allowedModels?.flatMap(model => allowed.filter(role => matching(model, role)))[0];
  return undefined;
}
