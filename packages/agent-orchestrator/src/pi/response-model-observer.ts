// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ModelRef, TaskRecord } from '../core/types.js';

export interface ProviderResponseObservation {
  fetch: typeof globalThis.fetch;
  transport: 'sse';
  observedModel(): ModelRef | undefined;
}

export interface ProviderResponseModelObserver {
  begin(input: { task: TaskRecord; model: ModelRef; fetch: typeof globalThis.fetch }): ProviderResponseObservation | undefined;
}

export interface SseJsonModelRule {
  provider: string;
  /** Formal raw response model id -> configured AiMo model id mappings. */
  aliases?: Record<string, string>;
}

const responseModel = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const response = row.response && typeof row.response === 'object' && !Array.isArray(row.response) ? row.response as Record<string, unknown> : undefined;
  const candidate = typeof row.model === 'string' ? row.model
    : typeof row.modelVersion === 'string' ? row.modelVersion
      : typeof response?.model === 'string' ? response.model
        : typeof response?.modelVersion === 'string' ? response.modelVersion : undefined;
  return candidate?.trim() || undefined;
};

/** Explicit per-request SSE observer. It never replaces or patches global fetch. */
export class SseJsonResponseModelObserver implements ProviderResponseModelObserver {
  private readonly rules: Map<string, { provider: string; aliases: Map<string, string> }>;
  constructor(rules: readonly SseJsonModelRule[], private readonly maxProbeBytes = 512 * 1024) {
    if (!Number.isSafeInteger(maxProbeBytes) || maxProbeBytes < 1024 || maxProbeBytes > 5 * 1024 * 1024) throw new Error('response_model_probe_limit_invalid');
    this.rules = new Map(rules.map(rule => [rule.provider, { provider: rule.provider, aliases: new Map(Object.entries(rule.aliases ?? {})) }]));
    if (this.rules.size !== rules.length || rules.some(rule => !rule.provider || Object.entries(rule.aliases ?? {}).some(([raw, configured]) => !raw || raw.length > 256 || !configured || configured.length > 256))) throw new Error('response_model_rule_invalid');
  }
  begin({ model, fetch }: { task: TaskRecord; model: ModelRef; fetch: typeof globalThis.fetch }): ProviderResponseObservation | undefined {
    const rule = this.rules.get(model.provider);
    if (!rule) return undefined;
    let rawModel: string | undefined; let inspected = 0; let buffer = ''; let probing = true;
    const decoder = new TextDecoder();
    const inspectLine = (line: string) => {
      const trimmed = line.trim(); const json = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
      if (!json || json === '[DONE]') return;
      try { rawModel ??= responseModel(JSON.parse(json)); } catch { /* A partial/non-JSON SSE event carries no identity. */ }
    };
    const observingFetch: typeof globalThis.fetch = async (input, init) => {
      const response = await fetch(input, init);
      // The caller explicitly selected SSE observation. Some authenticated gateways
      // omit or rewrite Content-Type, so the bounded parser cannot use that header as evidence.
      if (!response.ok || !response.body || rawModel) return response;
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          controller.enqueue(chunk);
          if (!probing || rawModel) return;
          inspected += chunk.byteLength;
          if (inspected > this.maxProbeBytes) { probing = false; buffer = ''; return; }
          buffer += decoder.decode(chunk, { stream: true });
          let end: number;
          while ((end = buffer.indexOf('\n')) >= 0) { inspectLine(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
        },
        flush: () => { if (probing && !rawModel) { buffer += decoder.decode(); inspectLine(buffer); } },
      }));
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    };
    return {
      fetch: observingFetch,
      transport: 'sse',
      observedModel: () => rawModel ? { provider: model.provider, id: rule.aliases.get(rawModel) ?? rawModel } : undefined,
    };
  }
}
