// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { focusModeText } from './focus-mode.text.js';
import { createElement as h, type ReactNode } from 'react';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { closesOnDoubleClick } from './view-toggle.js';

/**
 * Enlarges one card's content over a dimmed canvas. The canvas viewport and selection are never
 * touched while it is open, so closing returns to exactly where the user was, with focus back on
 * the card. Like the double-click that opened it, a double-click on its background closes it.
 */
export function FocusMode({ title, onClose, returnFocus, children }: { title: string; onClose(): void; returnFocus?(): HTMLElement | null | undefined; children?: ReactNode }) {
  return h(Dialog, { open: true, onOpenChange: (open: boolean) => { if (!open) onClose(); } },
    h(DialogContent, {
      title, closeLabel: focusModeText.close, size: 'lg',
      onCloseAutoFocus: (event: Event) => { const target = returnFocus?.(); if (target) { event.preventDefault(); target.focus({ preventScroll: true }); } },
      onDoubleClick: (event: React.MouseEvent) => { if (closesOnDoubleClick(event.target)) onClose(); },
    }, children));
}
