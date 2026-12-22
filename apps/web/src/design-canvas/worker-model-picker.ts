// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h } from 'react';
import type { WorkerModelCatalog, WorkerModelRef } from '@aimo/contracts/web';
import { workerModelKey } from './worker-model.js';
import { workerPickerText as text } from './worker-model-picker.text.js';

export function workerModelLabel(model: WorkerModelRef): string {
  const names: Record<string, string> = {
    'deepseek/deepseek-v4.1-flash-1017': 'DeepSeek Flash · 1017',
    'xiaomi/mimo-v2.6-pro': 'MiMo V2.6 Pro',
    'xiaomi/mimo-v2.6-pro-ultraspeed': 'MiMo V2.6 Pro UltraSpeed',
    'gpt-6-luna': 'GPT-6 Luna', 'gpt-6.1-sol': 'GPT-6.1 Sol',
  };
  return names[model.id] ?? model.id;
}

export function WorkerModelPicker({ catalog, selected, disabled, onChange }: { catalog?: WorkerModelCatalog; selected?: string; disabled: boolean; onChange(value: string | undefined): void }) {
  if (!catalog?.enabled || !catalog.models.length) return null;
  const value = catalog.models.some(model => workerModelKey(model) === selected) ? selected : '';
  return h('label', { className: 'ml-auto inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground', title: disabled ? text.busy : text.hint },
    h('span', {}, text.label),
    h('select', { 'aria-label': text.label, value, disabled,
      className: 'max-w-48 rounded-md border-0 bg-transparent py-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
      onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onChange(event.target.value || undefined) },
    h('option', { value: '' }, text.automatic),
    ...catalog.models.map(model => h('option', { key: workerModelKey(model), value: workerModelKey(model) }, workerModelLabel(model)))));
}
