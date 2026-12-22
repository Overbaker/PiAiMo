// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { WorkerModelCatalog, WorkerModelRef, WorkerRunConfig } from '@aimo/contracts/web';

export const workerModelKey = (model: WorkerModelRef): string => `${model.provider}/${model.id}`;

/** A chosen model only narrows the set routing may use; no choice leaves routing to the service. */
export function workerRunConfig(catalog: WorkerModelCatalog | undefined, key: string | undefined): WorkerRunConfig | undefined {
  if (!catalog?.enabled || !key) return undefined;
  const model = catalog.models.find(value => workerModelKey(value) === key);
  return model ? { allowedModels: [model] } : undefined;
}
