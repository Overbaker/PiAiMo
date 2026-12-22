// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { layoutWorkerText, layoutWorkerTextByLocale } from './layout-worker.text.js';
import { pick, type Locale } from '../i18n.js';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ELK as ElkEngine } from 'elkjs/lib/elk-api.js';

const elk = new (ELK as unknown as { new(options: { workerFactory: () => Worker }): ElkEngine })({ workerFactory: () => new Worker('/elk-layout-engine.js') });
const channel = globalThis as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage(value: unknown): void };
channel.onmessage = event => {
  const input = event.data as { requestId: string; nodes: Array<{ id: string; width: number; height: number }>; edges: Array<{ id: string; source: string; target: string }>; locale?: Locale };
  const text = input?.locale === 'zh' || input?.locale === 'en' ? pick(layoutWorkerTextByLocale, input.locale) : layoutWorkerText;
  void (async () => {
    if (!input || typeof input.requestId !== 'string' || !Array.isArray(input.nodes) || !Array.isArray(input.edges) || input.nodes.length > 500 || input.edges.length > 1000) throw new Error(text.limit);
    const ids = new Set(input.nodes.map(node => node.id));
    if (ids.size !== input.nodes.length || input.nodes.some(node => typeof node.id !== 'string' || !Number.isFinite(node.width) || !Number.isFinite(node.height) || node.width <= 0 || node.height <= 0)) throw new Error(text.invalidNodes);
    const result = await elk.layout({ id: 'root', layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.spacing.nodeNode': '40', 'elk.layered.spacing.nodeNodeBetweenLayers': '60' }, children: input.nodes, edges: input.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)).map(edge => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })) });
    channel.postMessage({ requestId: input.requestId, nodes: (result.children ?? []).map(node => ({ id: node.id, x: node.x ?? 0, y: node.y ?? 0 })) });
  })().catch(error => channel.postMessage({ requestId: input?.requestId, error: error instanceof Error ? error.message : text.failed }));
};
