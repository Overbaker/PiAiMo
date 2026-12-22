// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TutorialBox, TutorialTarget } from './tutorial-steps.js';

/** Measure the control in the replay DOM; never guess its click position from a whole-card rectangle. */
export function resolveTutorialTarget(document: Document, target: TutorialTarget): TutorialBox | null {
  if (target.point) return target.point;
  if (!target.selector) return null;
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(target.selector));
  for (const candidate of candidates) {
    const searchable = [candidate.getAttribute('aria-label'), candidate.getAttribute('title'), candidate.textContent].filter(Boolean).join(' ');
    if (target.text && !searchable.includes(target.text)) continue;
    const elements = target.within ? Array.from(candidate.querySelectorAll<HTMLElement>(target.within)) : [candidate];
    for (const element of elements) {
      const bounds = element.getBoundingClientRect();
      if (bounds.width < 2 || bounds.height < 2 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const x = Math.max(0, bounds.x), y = Math.max(0, bounds.y);
      const width = Math.min(1440, bounds.right) - x, height = Math.min(900, bounds.bottom + (target.extendBottom ?? 0)) - y;
      if (width > 2 && height > 2) return { x, y, width, height };
    }
  }
  return null;
}

/** Fit a readable neighbourhood around one control; overview is an explicit secondary view. */
export function tutorialCamera(width: number, height: number, target: TutorialBox | null, overview: boolean, context: 'control' | 'image' | 'point' = 'control') {
  const fit = Math.min(width / 1440, height / 900);
  if (!target || overview) return { scale: fit, x: (width - 1440 * fit) / 2, y: (height - 900 * fit) / 2 };
  const narrow = width < 600;
  const contextWidth = Math.max(narrow ? 330 : context === 'point' ? 780 : context === 'image' ? 340 : 520, target.width + (context === 'image' ? 80 : narrow ? 72 : 180));
  const contextHeight = Math.max(narrow ? 220 : context === 'point' ? 520 : context === 'image' ? 220 : 300, target.height + (context === 'image' ? 80 : narrow ? 72 : 160));
  const scale = Math.max(fit, Math.min(context === 'image' ? 2.5 : 1.65, width / contextWidth, height / contextHeight));
  const visibleWidth = width / scale, visibleHeight = height / scale;
  const left = Math.max(0, Math.min(1440 - visibleWidth, target.x + target.width / 2 - visibleWidth / 2));
  const top = Math.max(0, Math.min(900 - visibleHeight, target.y + target.height / 2 - visibleHeight / 2));
  return { scale, x: -left * scale, y: -top * scale };
}
