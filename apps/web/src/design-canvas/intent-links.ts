// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { intentLinksText } from './intent-links.text.js';
import type { CanvasTaskArea, DesignGraphRelation, DesignIntentPurpose, DesignRelationPurposeGateResult } from '@aimo/contracts/web';

export const intentPurposes: Array<{ value: DesignIntentPurpose; label: string; hint: string }> = [
  { value: 'reference', label: intentLinksText.reference, hint: intentLinksText.referenceHint },
  { value: 'constraint', label: intentLinksText.constraint, hint: intentLinksText.constraintHint },
  { value: 'input_data', label: intentLinksText.inputData, hint: intentLinksText.inputDataHint },
  { value: 'iterated_from', label: intentLinksText.iteratedFrom, hint: intentLinksText.iteratedFromHint },
  { value: 'compare', label: intentLinksText.compare, hint: intentLinksText.compareHint },
  { value: 'unspecified', label: intentLinksText.other, hint: intentLinksText.otherHint },
];
export const purposeLabel = (purpose: DesignIntentPurpose): string => intentPurposes.find(value => value.value === purpose)?.label ?? intentLinksText.other;

const fallbackReasons: Record<NonNullable<DesignRelationPurposeGateResult['reason']>, string> = {
  gate_unavailable: intentLinksText.unavailable, gate_failed: intentLinksText.failed, timeout: intentLinksText.timeout, invalid_option: intentLinksText.invalid, low_confidence: intentLinksText.lowConfidence, port_fallback: intentLinksText.portFallback,
};
/** How a suggestion reads in the editor; a fallback is never shown as a real suggestion. */
export function suggestionText(result: DesignRelationPurposeGateResult | undefined): string | undefined {
  if (!result) return undefined;
  if (result.fallback) return intentLinksText.noSuggestion(result.reason ? intentLinksText.reasonSuffix(fallbackReasons[result.reason]) : '');
  return intentLinksText.suggested(purposeLabel(result.purpose), result.confidence !== undefined ? intentLinksText.confidence(Math.round(result.confidence * 100)) : '');
}

export type IntentLinkState = 'suggested' | 'confirmed' | 'stale';
export const isIntentLink = (relation: DesignGraphRelation): boolean => relation.kind === 'references' && relation.purpose !== undefined;

/** A suggestion is unconfirmed until a person accepts it; a confirmed link whose ends changed is stale. */
export function intentLinkState(relation: DesignGraphRelation): IntentLinkState {
  if (relation.provenance !== 'user') return 'suggested';
  return relation.stale ? 'stale' : 'confirmed';
}

export function intentLinkLabel(relation: DesignGraphRelation): string {
  const state = intentLinkState(relation), purpose = purposeLabel(relation.purpose ?? 'unspecified'), sketch = relation.sketchAnnotationRef ? intentLinksText.sketch : '';
  if (state === 'suggested' && (relation.purpose ?? 'unspecified') === 'unspecified') return intentLinksText.unsuggested;
  return state === 'suggested' ? intentLinksText.suggestedLabel(purpose) : state === 'stale' ? intentLinksText.stale(purpose, sketch) : `${purpose}${sketch}${intentLinksText.confirmed}`;
}

type Side = 'top' | 'right' | 'bottom' | 'left';
export const cardSides: Side[] = ['top', 'right', 'bottom', 'left'];
export const sideHandle = (side: Side): string => `@side-${side}`;

/**
 * The drawn sides follow the cards' current positions; the stored link only names its two
 * resources, so the side a drag started from never changes what is saved.
 */
export function linkSides(source: { x: number; y: number; width: number; height: number }, target: { x: number; y: number; width: number; height: number }): { sourceHandle: string; targetHandle: string } {
  const dx = target.x + target.width / 2 - (source.x + source.width / 2), dy = target.y + target.height / 2 - (source.y + source.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { sourceHandle: sideHandle('right'), targetHandle: sideHandle('left') } : { sourceHandle: sideHandle('left'), targetHandle: sideHandle('right') };
  return dy >= 0 ? { sourceHandle: sideHandle('bottom'), targetHandle: sideHandle('top') } : { sourceHandle: sideHandle('top'), targetHandle: sideHandle('bottom') };
}

/** Input cards that are resources the service cannot infer from artifact references. */
export function inputResourceIds(area: CanvasTaskArea): string[] {
  const placed = new Map(area.placements.map(placement => [placement.placementId, placement]));
  const ids = area.draft.references.flatMap(reference => { const ref = placed.get(reference.cardId)?.resourceRef; return ref?.kind === 'resource' ? [ref.resourceId] : []; });
  return [...new Set(ids)];
}
