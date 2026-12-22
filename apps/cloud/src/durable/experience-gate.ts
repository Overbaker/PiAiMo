// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DurableModels } from '@aimo/durable-host';
import { captureGatePrompt, type ExperienceGatePort } from '../experience/gate.js';

/** Prefer the inexpensive DeepSeek Flash role; retain workerFast for older installations. */
export function createDurableExperienceGate(models: DurableModels): ExperienceGatePort | undefined {
  const role = models.roles.workerDeepSeekFlash ?? models.roles.workerFast;
  if (!role || !models.health[role.role]?.available) return;
  return async (input, signal) => {
    signal.throwIfAborted();
    const model = models.models.getModel(role.provider, role.id);
    if (!model || !await models.models.checkAuth(role.provider, { signal })) return { unavailable: 'gate_unavailable' };
    const prompt = captureGatePrompt(input);
    const answer = await models.models.completeSimple(model, {
      systemPrompt: prompt.system,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }], timestamp: Date.now() }],
    // Omitting reasoning selects the SDK's off mapping (OpenRouter sends effort: none).
    }, { signal, maxTokens: 1200 });
    if (answer.stopReason === 'error' || answer.stopReason === 'aborted') return { unavailable: 'gate_failed' };
    return { text: answer.content.filter(part => part.type === 'text').map(part => part.text).join('\n'), model: role.provider + '/' + role.id };
  };
}
