// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Double-click opens a card's view and closes it again. Inside an open view a double-click closes it only on its
 * background or on the picture shown: never on a control, a text field, an editable or drawing surface, on text
 * (double-clicking a word still selects that word), or when it selected some text.
 */
export function closesOnDoubleClick(target: EventTarget | null, selection: Pick<Selection, 'toString'> | null = globalThis.getSelection?.() ?? null): boolean {
  const element = target as Element | null;
  if (!element || typeof element.closest !== 'function') return false;
  if (element.closest('input, textarea, select, button, a[href], label, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="textbox"], canvas, .monaco-editor, .no-dblclick-close')) return false;
  if ([...(element.childNodes ?? [])].some(node => node.nodeType === 3 && node.textContent?.trim())) return false;
  return !selection?.toString().trim();
}
