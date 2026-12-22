// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { Node, Viewport } from '@xyflow/react';
import { toolForKey, type CanvasTool } from './canvas-tools.js';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
export const MODIFIER_LABEL = isMac ? '⌘' : 'Ctrl';
export const ALT_LABEL = isMac ? '⌥' : 'Alt';
export const SHIFT_LABEL = isMac ? '⇧' : 'Shift';

export type CanvasShortcut =
  | { kind: 'help' } | { kind: 'focus-dock' } | { kind: 'deselect' } | { kind: 'delete' } | { kind: 'duplicate' }
  | { kind: 'copy' } | { kind: 'paste' } | { kind: 'export' } | { kind: 'preview' } | { kind: 'focus' }
  | { kind: 'connections' } | { kind: 'details' } | { kind: 'undo' } | { kind: 'redo' } | { kind: 'zoom-in' } | { kind: 'zoom-out' }
  | { kind: 'zoom-reset' } | { kind: 'fit' } | { kind: 'reference' } | { kind: 'compare' } | { kind: 'select-all' }
  | { kind: 'nudge'; dx: number; dy: number } | { kind: 'tool'; tool: CanvasTool };

export interface ShortcutKey { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean }

/**
 * Maps a key press to a canvas command. Letter commands use the physical key (`code`) so that
 * Option on macOS, which changes `key` to an accented character, and non-Latin layouts still work.
 */
/** `toolActive`: a tool other than Select is on, so Escape has something to cancel even without a selection. */
export function resolveCanvasShortcut(event: ShortcutKey, selected: boolean, toolActive = false): CanvasShortcut | undefined {
  const mod = !!(event.metaKey || event.ctrlKey), shift = !!event.shiftKey, alt = !!event.altKey;
  const letter = event.code?.startsWith('Key') ? event.code.slice(3) : event.key.length === 1 ? event.key.toUpperCase() : '';
  const plain = !mod && !alt;
  if (event.key === '?') return { kind: 'help' };
  if ((plain && !shift && event.key === '/') || (mod && letter === 'K')) return { kind: 'focus-dock' };
  if (event.key === 'Escape') return selected || toolActive ? { kind: 'deselect' } : undefined;
  if (plain && (event.key === 'Delete' || event.key === 'Backspace')) return selected ? { kind: 'delete' } : undefined;
  if (alt && !mod && letter === 'C') return selected ? { kind: 'reference' } : undefined;
  if (alt && !mod && letter === 'V') return selected ? { kind: 'compare' } : undefined;
  if (mod && !alt) {
    if (shift && letter === 'E') return { kind: 'export' };
    if (shift && letter === 'Z') return { kind: 'redo' };
    // `+` and `_` need Shift on most layouts, so zoom keys are read before Shift is refused.
    if (event.key === '=' || event.key === '+') return { kind: 'zoom-in' };
    if (event.key === '-' || event.key === '_') return { kind: 'zoom-out' };
    if (shift) return undefined;
    if (letter === 'A') return { kind: 'select-all' };
    if (letter === 'D') return selected ? { kind: 'duplicate' } : undefined;
    if (letter === 'C') return selected ? { kind: 'copy' } : undefined;
    if (letter === 'V') return { kind: 'paste' };
    if (letter === 'Z') return { kind: 'undo' };
    if (letter === 'Y') return { kind: 'redo' };
    if (event.key === '0') return { kind: 'zoom-reset' };
    if (event.key === '1') return { kind: 'fit' };
    return undefined;
  }
  if (!plain) return undefined;
  if (shift && (event.code === 'Digit1' || event.key === '!')) return { kind: 'fit' };
  if (shift && (event.code === 'Digit2' || event.key === '@')) return selected ? { kind: 'focus' } : undefined;
  if (shift && letter === 'P') return selected ? { kind: 'preview' } : undefined;
  if (shift) return undefined;
  if (letter === 'F') return selected ? { kind: 'focus' } : undefined;
  if (letter === 'X') return { kind: 'connections' };
  if (letter === 'I') return selected ? { kind: 'details' } : undefined;
  const tool = letter ? toolForKey(letter) : undefined;
  if (tool) return { kind: 'tool', tool };
  const arrows: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  const arrow = arrows[event.key];
  return arrow && selected ? { kind: 'nudge', dx: arrow[0] * 10, dy: arrow[1] * 10 } : undefined;
}

/** Keys typed into form controls, dialogs and menus belong to them, not to the canvas. */
export function ownsKeyboard(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], [role="switch"], [role="slider"], dialog, [aria-expanded="true"]')) return true;
  return !!document.querySelector('dialog[open], [aria-modal="true"]');
}

export type CanvasShortcutHandlers = Partial<Record<Exclude<CanvasShortcut['kind'], 'nudge' | 'tool'>, () => boolean | void>> & {
  nudge?: (dx: number, dy: number) => void;
  /** Receives the viewport after a keyboard zoom or fit, so it is saved like a move made with the view buttons. */
  viewportChanged?: (viewport: Viewport) => void;
  /** Returns false when the tool does not apply here, so the key is left alone. */
  tool?: (tool: CanvasTool) => boolean | void;
};

/** Runs a keyboard zoom or fit, then reports where the view ended up. */
export async function moveView(move: () => Promise<unknown>, flow: { getViewport(): Viewport }, handlers: Pick<CanvasShortcutHandlers, 'viewportChanged'>): Promise<void> {
  await move();
  handlers.viewportChanged?.(flow.getViewport());
}

/**
 * Marks the focused preview of a card in mark mode. Its arrow keys move the mark cursor (and Enter marks it),
 * so they are not taken as the card's nudge; tool letters and Escape still reach the canvas.
 */
export const MARK_KEYBOARD_ATTRIBUTE = 'data-mark-keyboard';

/** What the window key listeners read: the latest selection, tool state and handlers. */
export interface CanvasKeyState<NodeType extends Node = Node> { selectedNode?: NodeType; hasSelection?: boolean; toolActive?: boolean; handlers: CanvasShortcutHandlers }
type KeyFlow = Pick<ReturnType<typeof useReactFlow>, 'zoomIn' | 'zoomOut' | 'zoomTo' | 'fitView' | 'getViewport'>;

/** The canvas's key listener (window, bubble phase): keys nobody else handled become canvas commands. */
export function handleCanvasKey<NodeType extends Node = Node>(event: KeyboardEvent, state: CanvasKeyState<NodeType>, flow: KeyFlow): void {
  // An input method owns every key while it composes; some browsers report that only as key code 229.
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (ownsKeyboard(event.target)) {
    if (event.key === 'Escape' && event.target instanceof HTMLElement && event.target.closest('.aimo-dialogue-dock')) event.target.blur();
    return;
  }
  const { selectedNode: node, hasSelection, toolActive, handlers: bound } = state;
  if (event.key.toLowerCase() === 'c' && (event.metaKey || event.ctrlKey) && window.getSelection()?.toString()) return;
  const shortcut = resolveCanvasShortcut(event, hasSelection ?? !!node, !!toolActive);
  if (!shortcut) return;
  const zoom = { 'zoom-in': () => flow.zoomIn(), 'zoom-out': () => flow.zoomOut(), 'zoom-reset': () => flow.zoomTo(1), fit: () => flow.fitView({ includeHiddenNodes: true, padding: 0.3, duration: 300 }) } as const;
  if (shortcut.kind in zoom) { event.preventDefault(); void moveView(zoom[shortcut.kind as keyof typeof zoom], flow, bound); return; }
  // The canvas's own focus (reveal containers, detail zoom, save the view) wins over a plain fit.
  if (shortcut.kind === 'focus' && !bound.focus && node) { event.preventDefault(); void moveView(() => flow.fitView({ nodes: [node], padding: 0.5, duration: 300 }), flow, bound); return; }
  if (shortcut.kind === 'focus-dock') { event.preventDefault(); document.querySelector<HTMLTextAreaElement>('.aimo-dock-textarea')?.focus(); return; }
  if (shortcut.kind === 'nudge') { if (bound.nudge) { event.preventDefault(); bound.nudge(shortcut.dx, shortcut.dy); } return; }
  if (shortcut.kind === 'tool') { if (bound.tool && bound.tool(shortcut.tool) !== false) event.preventDefault(); return; }
  const handler = bound[shortcut.kind];
  if (!handler) return;
  if (handler() !== false) event.preventDefault();
}

/**
 * A focused card would otherwise take arrow keys itself: React Flow moves its internal copy
 * without an edit, so the move is neither saved nor undoable. Arrows on a card are taken first
 * (window, capture phase) and become the canvas's saved, undoable nudge. A preview in mark mode
 * keeps its own arrows: they move its mark cursor.
 */
export function takeCardArrows<NodeType extends Node = Node>(event: KeyboardEvent, state: CanvasKeyState<NodeType>): void {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !(event.target instanceof Element)) return;
  if (!event.target.closest('.react-flow__node, .react-flow__nodesselection-rect') || ownsKeyboard(event.target) || event.target.matches(`[${MARK_KEYBOARD_ATTRIBUTE}]`)) return;
  const shortcut = resolveCanvasShortcut(event, true);
  if (shortcut?.kind !== 'nudge') return;
  event.preventDefault(); event.stopPropagation();
  if (state.hasSelection ?? !!state.selectedNode) state.handlers.nudge?.(shortcut.dx, shortcut.dy);
}

/** `hasSelection` covers a multi-card selection, which has no single `selectedNode`. */
export function CanvasKeyboardController<NodeType extends Node = Node>({ selectedNode, hasSelection, toolActive, handlers }: { selectedNode?: NodeType; hasSelection?: boolean; toolActive?: boolean; handlers: CanvasShortcutHandlers }) {
  const flow = useReactFlow();
  const latest = useRef<CanvasKeyState<NodeType>>({ selectedNode, hasSelection, toolActive, handlers });
  latest.current = { selectedNode, hasSelection, toolActive, handlers };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => handleCanvasKey(event, latest.current, flow);
    const takeArrows = (event: KeyboardEvent) => takeCardArrows(event, latest.current);
    window.addEventListener('keydown', takeArrows, { capture: true });
    window.addEventListener('keydown', handleKeyDown);
    return () => { window.removeEventListener('keydown', takeArrows, { capture: true }); window.removeEventListener('keydown', handleKeyDown); };
  }, [flow]);

  return null;
}
