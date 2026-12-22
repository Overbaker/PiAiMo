// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { modelKey, OrchestrationError } from './types.js';
import type { ModelChoice, ModelRef, WorkerModelPolicy } from './types.js';

export function resolveWorkerModel(policy: WorkerModelPolicy, explicit?: ModelChoice): { requested: ModelChoice; model: ModelRef } {
  const resolve = (choice: ModelChoice): ModelRef => {
    if (typeof choice !== 'string') {
      if (!choice || typeof choice.provider !== 'string' || typeof choice.id !== 'string' || !choice.provider || !choice.id) throw new OrchestrationError('worker_model_invalid');
      return { provider: choice.provider, id: choice.id };
    }
    const alias = Object.hasOwn(policy.aliases ?? {}, choice) ? policy.aliases![choice] : undefined;
    if (alias) return resolve(alias);
    const exact = policy.allowed.find(model => modelKey(model) === choice);
    if (!exact) throw new OrchestrationError('worker_model_unavailable');
    return { ...exact };
  };
  const requested = explicit ?? policy.lockedModel ?? policy.fastModel ?? policy.serviceFastModel;
  if (requested === undefined) throw new OrchestrationError('fast_model_not_configured');
  const model = resolve(requested);
  if (policy.lockedModel && modelKey(resolve(policy.lockedModel)) !== modelKey(model)) throw new OrchestrationError('worker_model_policy_conflict');
  if (!policy.allowed.some(allowed => modelKey(allowed) === modelKey(model))) throw new OrchestrationError('worker_model_not_allowed');
  return { requested, model };
}
