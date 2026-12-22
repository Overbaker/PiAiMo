// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { open, readFile, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { stream } from '@earendil-works/pi-ai/api/openai-completions';
import type { AssistantMessage, Model } from '@earendil-works/pi-ai';
import { createRegistry, Harness, ToolResultEntry } from '@earendil-works/pi-durable';
import { MemoryStorage } from '@earendil-works/pi-durable/storage/memory';
import { durableSettings } from '../src/settings.js';
import { imageSpikeModels, spikeExtension, spikeImage, spikeModel, spikePrompt } from './image-spike-fixture.js';

/** Same model through OpenRouter (Chat Completions transport); the Durable conversation still uses the fixture model id. */
const openrouterModel: Model<'openai-completions'> = {
  id: process.env.AIMO_SPIKE_MODEL ?? 'openai/gpt-6-astra', name: 'OpenRouter image spike', provider: 'openrouter', api: 'openai-completions',
  baseUrl: 'https://openrouter.ai/api/v1', input: ['text', 'image'], reasoning: true,
  contextWindow: 1050000, maxTokens: 128000,
  cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  compat: { thinkingFormat: 'openrouter' },
};

function checkAuthPath(path: string): void {
  const absolute = resolve(path);
  if (absolute.split(sep).includes('.codex') || ['/var/lib/aimo-model', '/etc/aimo'].some(root => absolute === root || absolute.startsWith(`${root}${sep}`))) {
    throw new Error('AIMO_SPIKE_AUTH must be a dedicated credential file outside protected credential directories');
  }
}

async function main(): Promise<void> {
  const authPath = process.env.AIMO_SPIKE_AUTH;
  const outPath = process.env.AIMO_SPIKE_OUT;
  if (!authPath || !outPath) throw new Error('Set AIMO_SPIKE_AUTH and AIMO_SPIKE_OUT; no credential defaults are used');
  checkAuthPath(authPath);
  const canonicalAuth = await realpath(authPath);
  checkAuthPath(canonicalAuth);
  const auth: unknown = JSON.parse(await readFile(canonicalAuth, 'utf8'));
  if (!auth || typeof auth !== 'object' || !('accessToken' in auth) || typeof auth.accessToken !== 'string' || !auth.accessToken.trim()) {
    throw new Error('AIMO_SPIKE_AUTH must contain JSON with a nonempty accessToken');
  }
  const accessToken = auth.accessToken;
  const output = await open(outPath, 'wx', 0o600);
  const evidence: Record<string, unknown> = {
    startedAt: new Date().toISOString(), piVersion: '1.4.0', model: `${openrouterModel.provider}/${openrouterModel.id}`,
    reasoning: 'high', transport: 'openai-completions', status: 'pending',
    image: { ...spikeImage, width: 32, height: 32, sha256: createHash('sha256').update(Buffer.from(spikeImage.data, 'base64')).digest('hex') },
    request: null, response: null, providerEvents: [], realRequests: 0,
  };
  let response: AssistantMessage | undefined;
  const { models } = imageSpikeModels(async context => {
    evidence.realRequests = Number(evidence.realRequests) + 1;
    if (evidence.realRequests !== 1) throw new Error('The image spike permits exactly one real request');
    response = await stream(openrouterModel, context, {
      apiKey: accessToken, env: {}, reasoningEffort: 'high', toolChoice: 'none',
      maxRetries: 0, timeoutMs: 180_000, signal: AbortSignal.timeout(180_000),
      onPayload: body => { evidence.request = structuredClone(body); },
      onProviderStreamEvent: event => { (evidence.providerEvents as unknown[]).push(structuredClone(event)); },
    }).result();
    evidence.response = response;
    return response;
  });
  const registry = createRegistry();
  registry.install(spikeExtension);
  let harness: Harness | undefined;
  try {
    harness = await Harness.open(new MemoryStorage(), { models, registry, settings: durableSettings() }, BACKGROUND_CONTEXT);
    harness.resume();
    const root = await harness.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: spikeModel.provider, modelId: spikeModel.id }, thinkingLevel: 'high', extensions: [spikeExtension] },
    });
    const before = await root.watch(BACKGROUND_CONTEXT);
    await before.stop();
    const submission = await root.submit({ type: 'input', content: spikePrompt }, BACKGROUND_CONTEXT);
    const settled = await submission.wait(BACKGROUND_CONTEXT);
    evidence.submission = settled;
    const reconnect = await root.watch(BACKGROUND_CONTEXT);
    try {
      evidence.reconnectedToolEntries = reconnect.value.entries.filter(entry => ToolResultEntry.is(entry));
    } finally {
      await reconnect.stop();
    }
    const answer = response?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
    evidence.answer = answer;
    if (settled.status !== 'done' || response?.stopReason !== 'stop' || !answer.trim()) {
      throw new Error('The real image request failed or returned no final text; see response evidence');
    }
    evidence.status = 'completed_pending_visual_review';
    console.log(answer);
  } catch (error) {
    evidence.status = 'failed';
    throw error;
  } finally {
    try {
      await harness?.close(BACKGROUND_CONTEXT);
    } finally {
      evidence.finishedAt = new Date().toISOString();
      try {
        await output.writeFile(`${JSON.stringify(evidence, null, 2)}\n`);
      } finally {
        await output.close();
      }
    }
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Image spike failed');
  process.exitCode = 1;
});
