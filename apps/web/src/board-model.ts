// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Annotation, ArtifactRef, Board, BoardCard, RunIntent, SelectionRef, TargetAddress } from '@aimo/contracts/web';
import { inCreationOrder } from './design-canvas/annotation-layer.js';

export function artifactKey(ref: ArtifactRef): string { return `${ref.artifactId}@${ref.version}`; }

export function freezeRunIntent(options: { clientRequestId: string; intent: string; board: Board; selectedCardIds: ReadonlySet<string>; referenceCards?: readonly BoardCard[]; selectedTarget?: TargetAddress; preference: RunIntent['preference']; approvalMode?: RunIntent['approvalMode']; previousRunId?: string }): RunIntent {
  const cards = options.referenceCards ?? options.board.cards.filter((card) => options.selectedCardIds.has(card.cardId));
  const refs = new Map<string, ArtifactRef>();
  const selectionRefs: SelectionRef[] = [];
  for (const card of cards) {
    refs.set(artifactKey(card.artifactRef), card.artifactRef);
    selectionRefs.push({ artifactRef: card.artifactRef, pageId: card.pageId, coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, region: { x: 0, y: 0, width: 1, height: 1 } });
  }
  // Creation order, so mark numbers in the prompt match the numbers drawn on the cards and the marked images.
  const annotations: Annotation[] = inCreationOrder(options.board.annotations).filter((annotation) => cards.some((card) => artifactKey(card.artifactRef) === artifactKey(annotation.artifactRef) && card.pageId === annotation.pageId));
  return structuredClone({ clientRequestId: options.clientRequestId, intent: options.intent, boardId: options.board.boardId, expectedBoardRevision: options.board.revision, inputArtifactRefs: [...refs.values()], selectionRefs, annotations, ...(options.selectedTarget ? { selectedTarget: options.selectedTarget } : {}), ...(options.preference ? { preference: options.preference } : {}), ...(options.approvalMode ? { approvalMode: options.approvalMode } : {}), ...(options.previousRunId ? { previousRunId: options.previousRunId } : {}) });
}
