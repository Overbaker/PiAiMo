// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export type CanvasSuggestionKind = 'inspect' | 'use_as_reference' | 'request_edit' | 'open_native';
export interface CanvasIntentResource { resourceId: string; label: string; actions: CanvasSuggestionKind[] }
export interface CanvasIntentAdviceInput { intent: string; resources: CanvasIntentResource[] }
export interface CanvasIntentCandidate { resourceId: string; action: CanvasSuggestionKind; confidence: number; label?: string }
export interface CanvasIntentSuggestion extends CanvasIntentCandidate { resourceLabel: string }
export interface CanvasIntentAdvisor { advise(input: CanvasIntentAdviceInput, signal: AbortSignal): Promise<CanvasIntentCandidate | null> }
export interface CanvasAdviceResult { suggestion?: CanvasIntentSuggestion; fallback: 'disabled' | 'unavailable' | 'timeout' | 'low_confidence' | 'invalid_candidate' | null }

/** Jev may suggest where to look; it never executes a canvas command or supplies target authority. */
export async function optionalCanvasAdvice(advisor: CanvasIntentAdvisor | undefined, input: CanvasIntentAdviceInput, options: { enabled: boolean; threshold?: number; timeoutMs?: number }): Promise<CanvasAdviceResult> {
  if (!options.enabled) return { fallback: 'disabled' };
  if (!advisor) return { fallback: 'unavailable' };
  const resources = input.resources.slice(0, 128).map(value => ({ resourceId: value.resourceId, label: value.label.slice(0, 256), actions: [...new Set(value.actions)].slice(0, 8) }));
  const bounded = { intent: input.intent.slice(0, 8192), resources };
  const controller = new AbortController(), timeoutMs = Math.min(3000, Math.max(50, options.timeoutMs ?? 800));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('Advice deadline exceeded')); }, timeoutMs);
  });
  try {
    const candidate = await Promise.race([advisor.advise(bounded, controller.signal), deadline]);
    if (!candidate) return { fallback: 'unavailable' };
    if (!Number.isFinite(candidate.confidence) || candidate.confidence > 1 || candidate.confidence < (options.threshold ?? .85)) return { fallback: 'low_confidence' };
    const resource = resources.find(value => value.resourceId === candidate.resourceId);
    if (!resource || !resource.actions.includes(candidate.action)) return { fallback: 'invalid_candidate' };
    return { fallback: null, suggestion: { resourceId: resource.resourceId, resourceLabel: resource.label, action: candidate.action, confidence: candidate.confidence, ...(candidate.label ? { label: candidate.label.slice(0, 256) } : {}) } };
  } catch (error) {
    return { fallback: controller.signal.aborted || error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'unavailable' };
  } finally { clearTimeout(timer); }
}
