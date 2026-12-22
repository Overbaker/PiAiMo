// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Message, ModelThinkingLevel } from '@earendil-works/pi-ai';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import type { DurableModels, ModelResolution } from '../models.js';

export interface CompactionResolution extends Omit<ModelResolution, 'role'> {
  readonly role: string;
  readonly thinkingLevel?: ModelThinkingLevel;
  readonly contextWindow?: number;
}
export interface RuntimeCompactionInput {
  messages: readonly Message[];
  instructions?: string;
  signal: AbortSignal;
  resolution?: CompactionResolution;
}

export function createRuntimeSummarizer(configuration: Pick<DurableModels, 'models' | 'compaction'>) {
  const summarize = async (input: RuntimeCompactionInput): Promise<string> => {
    const selected = input.resolution ?? configuration.compaction;
    if (input.resolution && (input.resolution.role !== 'compaction' || !input.resolution.provider || !input.resolution.id)) throw new Error('Persisted compaction resolution is invalid.');
    const provider = selected.provider ?? configuration.compaction.model.provider;
    const id = selected.id ?? configuration.compaction.model.modelId;
    const source = configuration.models.getModel(provider, id);
    if (!source || !await configuration.models.checkAuth(provider, { signal: input.signal })) throw new Error('Persisted compaction model is unavailable or unauthenticated.');
    const contextWindow = selected.contextWindow ?? source.contextWindow;
    const model = { ...source, contextWindow };
    if (!Number.isSafeInteger(contextWindow) || contextWindow < model.maxTokens) throw new Error('Persisted compaction model context window is invalid.');
    if (selected.thinkingLevel !== undefined && !getSupportedThinkingLevels(model).includes(selected.thinkingLevel)) throw new Error('Persisted compaction thinking level is unsupported.');
    const response = await configuration.models.completeSimple(model, {
      systemPrompt: 'Summarize the conversation for its continuation. Preserve concrete decisions, identifiers, unresolved work and required outputs.'
        + (input.instructions ? `\n${input.instructions}` : ''), messages: [...input.messages],
    }, { reasoning: selected.thinkingLevel === 'off' ? undefined : selected.thinkingLevel, signal: input.signal });
    if (response.stopReason === 'error' || response.stopReason === 'aborted') throw new Error(response.errorMessage ?? 'Compaction model did not complete.');
    const summary = response.content.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join('\n').trim();
    if (!summary) throw new Error('Compaction model returned an empty summary.');
    return summary;
  };
  return Object.assign(summarize, { role: configuration.compaction });
}
