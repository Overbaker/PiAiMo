// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { open } from 'node:fs/promises';
import type { ImageContent } from '@earendil-works/pi-ai';
import type { ArtifactRef } from '@aimo/contracts';
import type { Artifacts } from '../artifacts.js';
import type { Actor } from '../auth.js';

export const DECISION_PREVIEW_BYTE_LIMIT = 2 * 1024 * 1024;
export interface DecisionPreview extends ImageContent { card?: 'source' | 'target'; }
const previews = new WeakMap<Record<string, unknown>, readonly DecisionPreview[]>();
const mediaTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function attachDecisionPreviews(state: Record<string, unknown>, images: readonly DecisionPreview[]): void {
  previews.set(state, images.slice(0, 2).filter(image => mediaTypes.has(image.mimeType) && image.data.length > 0
    && image.data.length <= Math.ceil(DECISION_PREVIEW_BYTE_LIMIT / 3) * 4
    && Buffer.byteLength(image.data, 'base64') <= DECISION_PREVIEW_BYTE_LIMIT)
    .map(image => ({ type: 'image', data: image.data, mimeType: image.mimeType, ...(image.card === 'source' || image.card === 'target' ? { card: image.card } : {}) })));
}

export function decisionPreviews(state: Record<string, unknown>): readonly DecisionPreview[] {
  return previews.get(state) ?? [];
}

/** Only stored previewRefs are read; the card's original artifact is never an image source. */
export async function loadDecisionPreviews(artifacts: Artifacts | undefined, actor: Actor, projectId: string, cards: readonly (ArtifactRef | undefined)[]): Promise<DecisionPreview[]> {
  if (!artifacts) return [];
  const images: DecisionPreview[] = [];
  for (const [index, card] of cards.slice(0, 2).entries()) {
    if (!card) continue;
    try {
      const original = artifacts.authorize(actor, card);
      if (original.projectId !== projectId) continue;
      const ref = original.previewRefs[0];
      if (!ref || ref.artifactId === card.artifactId && ref.version === card.version) continue;
      const preview = artifacts.authorize(actor, ref);
      if (preview.projectId !== projectId || preview.availability !== 'available' || !mediaTypes.has(preview.mediaType)
        || preview.size <= 0 || preview.size > DECISION_PREVIEW_BYTE_LIMIT) continue;
      const file = await open(artifacts.path(ref), 'r');
      try {
        const size = (await file.stat()).size;
        if (size <= 0 || size > DECISION_PREVIEW_BYTE_LIMIT) continue;
        const bytes = Buffer.alloc(size);
        const { bytesRead } = await file.read(bytes, 0, size, 0);
        if (bytesRead === size) images.push({ type: 'image', data: bytes.toString('base64'), mimeType: preview.mediaType, card: index === 0 ? 'source' : 'target' });
      } finally { await file.close(); }
    } catch { /* Optional previews do not prevent a text decision. */ }
  }
  return images;
}
