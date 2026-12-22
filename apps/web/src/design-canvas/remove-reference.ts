// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, BoardCard, CanvasAreaDraft } from '@aimo/contracts/web';

/** Keep model views only while their exact artifact remains among explicit inputs. */
export function removeDraftReferences(draft: CanvasAreaDraft, remove: (card: BoardCard) => boolean): CanvasAreaDraft {
  const references = draft.references.filter(card => !remove(card));
  return { ...draft, references, ...(draft.modelViews ? { modelViews: draft.modelViews.filter(view => references.some(card => card.artifactRef.artifactId === view.artifactRef.artifactId && card.artifactRef.version === view.artifactRef.version)) } : {}) };
}

/**
 * A referenced card's input follows what the card shows: the same card id moves to the shown version and page. When
 * another input already names that version and page, this card's entry is dropped instead of duplicated.
 */
export function retargetDraftReference(draft: CanvasAreaDraft, cardId: string, artifactRef: ArtifactRef, pageId: string): CanvasAreaDraft {
  if (!draft.references.some(card => card.cardId === cardId)) return draft;
  const sameInput = (card: BoardCard) => card.cardId !== cardId && card.artifactRef.artifactId === artifactRef.artifactId && card.artifactRef.version === artifactRef.version && card.pageId === pageId;
  const references = draft.references.some(sameInput) ? draft.references.filter(card => card.cardId !== cardId) : draft.references.map(card => card.cardId === cardId ? { ...card, artifactRef: { artifactId: artifactRef.artifactId, version: artifactRef.version }, pageId } : card);
  return removeDraftReferences({ ...draft, references }, () => false);
}
