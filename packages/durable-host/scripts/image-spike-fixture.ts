// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ImageContent, Model } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';

export const spikeImage: ImageContent = {
  type: 'image',
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==',
};

export const spikeModel: Model<'openai-codex-responses'> = {
  id: 'gpt-6-astra', name: 'Image spike Astra', provider: 'openai-codex', api: 'openai-codex-responses',
  baseUrl: 'https://chatgpt.com/backend-api', input: ['text', 'image'], reasoning: true,
  contextWindow: 800000, maxTokens: 32768,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export const spikeTool = defineTool({
  name: 'spike_image',
  description: 'Return the generated image for the image transport spike.',
  parameters: Type.Object({}, { additionalProperties: false }),
  replay: 'safe',
  execute: async () => ({ output: [spikeImage] }),
});

export const spikeExtension = defineExtension({ name: 'image-spike', tools: [spikeTool] });
export const spikePrompt = 'Read the spike_image tool result and describe the image, including its dominant color and shape.';

export function imageSpikeModels(describe: FauxResponseFactory) {
  const faux = fauxProvider({ provider: spikeModel.provider, api: spikeModel.api });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall(spikeTool.name, {}, { id: 'image-spike-call' }), { stopReason: 'toolUse' }),
    describe,
  ]);
  const models = createModels();
  models.setProvider({ ...faux.provider, getModels: () => [spikeModel], getAllModels: () => [spikeModel] });
  return { models, faux };
}
