// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, HostApi, HostContext } from '@aimo/host-api';
import type { CodemodeOutputItem } from '@earendil-works/pi-codemode';
import type { ToolExecutionResult } from '@earendil-works/pi-durable';
import type { InnerContext, InnerEnvironment } from './types.js';

export async function writeScratch(environment: InnerEnvironment, path: string, text: string, context: InnerContext): Promise<void> {
  const directory = await environment.createDir('/scratch/codemode', { recursive: true }, context);
  if (!directory.ok) throw directory.error;
  const written = await environment.writeFile(path, text, context);
  if (!written.ok) throw written.error;
}

export function boundedText(items: readonly CodemodeOutputItem[], tokens: number) {
  const fullText = items.filter(item => item.type === 'text').map(item => item.text).join('');
  const limit = tokens * 4;
  if (fullText.length <= limit) return { items: [...items], fullText, spilled: false };
  const marker = '\n[truncated; full text in spill file]\n'.slice(0, limit);
  const remaining = limit - marker.length;
  const head = Math.ceil(remaining * 0.6);
  const tailStart = fullText.length - (remaining - head);
  const output: CodemodeOutputItem[] = [];
  let position = 0;
  let marked = false;
  for (const item of items) {
    if (item.type === 'image') {
      output.push(item);
      continue;
    }
    const end = position + item.text.length;
    let text = item.text.slice(0, Math.max(0, Math.min(item.text.length, head - position)));
    if (!marked && end > head) {
      text += marker;
      marked = true;
    }
    if (end > tailStart) text += item.text.slice(Math.max(0, tailStart - position));
    if (text) output.push({ type: 'text', text });
    position = end;
  }
  return { items: output, fullText, spilled: true };
}

export async function artifactImages(host: HostApi, context: HostContext, items: readonly CodemodeOutputItem[], callId: string) {
  const output: NonNullable<ToolExecutionResult['output']> = [];
  const artifacts: ArtifactRef[] = [];
  let refusedImages = 0;
  for (const item of items) {
    if (item.type === 'text') {
      output.push(item);
      continue;
    }
    if (artifacts.length === 4) {
      refusedImages += 1;
      continue;
    }
    const binary = atob(item.data);
    const stored = await host.artifacts.store(context, {
      name: `codemode-${encodeURIComponent(callId)}-${artifacts.length + 1}`,
      mimeType: item.mimeType, bytes: Uint8Array.from(binary, char => char.charCodeAt(0)),
    });
    if (!stored.ok) throw new Error(stored.error.message);
    artifacts.push(stored.value);
    output.push(item);
  }
  return { output, artifacts, refusedImages };
}
