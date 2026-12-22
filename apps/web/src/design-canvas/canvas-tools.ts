// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canvasToolsText } from './canvas-tools.text.js';
import type { SymbolName } from '../ui/material-symbols.js';

/**
 * The canvas tool rail. Every tool selects with a drag on empty canvas and moves a card pressed on it; space-drag,
 * the middle or right button and the trackpad pan. pen and shape draw straight onto pictures; note is a one-shot action
 * that returns to Select when done. Only the lasting tools are remembered between visits.
 */
export type CanvasTool = 'select' | 'pen' | 'shape' | 'note';

export interface CanvasToolSpec {
  tool: CanvasTool;
  label: string;
  /** Single-letter shortcut (the physical key), shown in the tooltip and the shortcuts guide. */
  key: string;
  icon: SymbolName;
  /** What the tool does, shown beside the rail while it is active. */
  hint: string;
  /** Workflow layers show only the tools that act on their nodes. */
  inWorkflow: boolean;
}

export const canvasTools: readonly CanvasToolSpec[] = [
  { tool: 'select', label: canvasToolsText.select, key: 'V', icon: 'arrow_selector_tool', hint: canvasToolsText.dragEmptySpaceToBoxSelectDrag, inWorkflow: true },
  { tool: 'pen', label: canvasToolsText.pen, key: 'P', icon: 'draw', hint: canvasToolsText.drawOnAnImageOrPdfCard, inWorkflow: false },
  { tool: 'shape', label: canvasToolsText.shapes, key: 'R', icon: 'shapes', hint: canvasToolsText.dragOnAnImageOrPdfCard, inWorkflow: false },
  { tool: 'note', label: canvasToolsText.note, key: 'N', icon: 'sticky_note_2', hint: canvasToolsText.clickEmptyCanvasSpaceToPlaceA, inWorkflow: false },
];

/** A toolbar action, deliberately outside the remembered tools and their keyboard shortcuts. */
export function captureToolState(sourceCount: number, busy: boolean) {
  return {
    label: canvasToolsText.capture,
    title: busy ? canvasToolsText.capturing : sourceCount ? canvasToolsText.capture : canvasToolsText.captureUnavailable,
    icon: (busy ? 'sync' : 'screenshot_region') as SymbolName,
    disabled: busy || sourceCount === 0,
    hasMenu: sourceCount > 1,
  };
}

const lasting: ReadonlySet<CanvasTool> = new Set(['select', 'pen', 'shape']);
/** One-shot tools act once and then hand the canvas back to Select. */
export const isLastingTool = (tool: CanvasTool): boolean => lasting.has(tool);
/** Tools that draw on a picture pressed under them instead of moving its card. */
export const isDrawingTool = (tool: CanvasTool): tool is 'pen' | 'shape' => tool === 'pen' || tool === 'shape';

export const toolSpec = (tool: CanvasTool): CanvasToolSpec => canvasTools.find(value => value.tool === tool)!;

export function availableTools(inWorkflow: boolean): CanvasToolSpec[] {
  return canvasTools.filter(value => !inWorkflow || value.inWorkflow);
}

/** A tool that does not apply to the current layer behaves as Select there. */
export function effectiveTool(tool: CanvasTool, inWorkflow: boolean): CanvasTool {
  return availableTools(inWorkflow).some(value => value.tool === tool) ? tool : 'select';
}

/** The tool a plain letter key selects; the letter is the physical key, so layouts and IMEs agree. */
export function toolForKey(letter: string): CanvasTool | undefined {
  return canvasTools.find(value => value.key === letter.toUpperCase())?.tool;
}

/**
 * How the canvas takes pointer gestures: in Select a drag on empty canvas draws a selection box; under pen / shape it
 * draws (canvas-ink.ts) and Shift+drag selects. In every tool the middle or right button, space-drag (React Flow's
 * pan key) and trackpad scrolling pan; pinching or Ctrl+scroll zooms.
 */
export function flowGesture(tool: CanvasTool): { selectionOnDrag: boolean; panOnDrag: number[]; panOnScroll: true; zoomOnPinch: true; zoomOnDoubleClick: false } {
  return { selectionOnDrag: !isDrawingTool(tool), panOnDrag: [1, 2], panOnScroll: true, zoomOnPinch: true, zoomOnDoubleClick: false };
}

type ToolStorage = Pick<Storage, 'getItem' | 'setItem'>;
export const toolStorageKey = (principalId: string | undefined): string => `aimo.canvas.tool.${principalId ?? 'anonymous'}`;
/** Tools remembered by earlier versions, as they are called now. */
const renamed: Record<string, CanvasTool> = { box: 'select', mark: 'pen' };

/** The lasting tool this user chose last; anything else (or unreadable storage) starts in Select. */
export function storedTool(principalId: string | undefined, storage: ToolStorage | undefined = globalThis.localStorage): CanvasTool {
  try {
    const value = storage?.getItem(toolStorageKey(principalId)) ?? '', tool = renamed[value] ?? value;
    return lasting.has(tool as CanvasTool) ? tool as CanvasTool : 'select';
  } catch { return 'select'; }
}

export function storeTool(principalId: string | undefined, tool: CanvasTool, storage: ToolStorage | undefined = globalThis.localStorage): void {
  if (!isLastingTool(tool)) return;
  try { storage?.setItem(toolStorageKey(principalId), tool); } catch { /* tool preference is optional */ }
}
