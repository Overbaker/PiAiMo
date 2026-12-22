// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { drawingControlsText } from './drawing-controls.text.js';
import { createElement as h, useEffect, useState } from 'react';
import { MARK_TEXT_LIMIT } from './annotation-layer.js';
import { penColors, penWidths, shapeKinds, shapePoints, strokePixels, type DrawingSettings, type ShapeKind } from './drawing.js';

const sample = { width: 20, height: 20 };
/**
 * Arrow keys move the choice within a radio group (and never reach the canvas, where they would nudge the selected
 * card); Tab enters the group at its chosen option.
 */
const radioKeys = (event: React.KeyboardEvent<HTMLDivElement>): void => {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  event.preventDefault(); event.stopPropagation();
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')], at = radios.indexOf(document.activeElement as HTMLButtonElement);
  const next = radios[(Math.max(at, 0) + step + radios.length) % radios.length]; next?.focus(); next?.click();
};
const radio = (checked: boolean) => ({ role: 'radio', 'aria-checked': checked, tabIndex: checked ? 0 : -1 });
/** A shape drawn as it will be drawn on the picture, small enough to sit in a button. */
function ShapeGlyph({ kind, color }: { kind: ShapeKind; color: string }) {
  const points = shapePoints(kind, { x: .15, y: kind === 'line' || kind === 'arrow' ? .8 : .2 }, { x: .85, y: kind === 'line' || kind === 'arrow' ? .2 : .8 }, sample);
  return h('svg', { viewBox: '0 0 1 1', width: 20, height: 20, 'aria-hidden': true },
    h('polyline', { points: points.map(point => `${point.x},${point.y}`).join(' '), fill: 'none', stroke: color, strokeWidth: .1, strokeLinecap: 'round', strokeLinejoin: 'round' }));
}

/**
 * The pen beside the tool rail while the pen or shape tool is on: what the colour means, how thick it draws and, for shapes,
 * which shape a drag makes. Each choice shows itself as it will look on the picture.
 */
export function DrawingBar({ tool, settings, onChange }: { tool: 'pen' | 'shape'; settings: DrawingSettings; onChange(next: DrawingSettings): void }) {
  const { color, width } = settings.pen;
  return h('div', { className: 'drawing-bar nodrag nopan', role: 'toolbar', 'aria-label': tool === 'pen' ? drawingControlsText.penSettings : drawingControlsText.shapeSettings },
    tool === 'shape' && h('div', { className: 'drawing-bar-group', role: 'radiogroup', 'aria-label': drawingControlsText.shape, onKeyDown: radioKeys },
      ...shapeKinds.map(entry => h('button', { key: entry.kind, type: 'button', ...radio(settings.shape === entry.kind), 'aria-label': entry.label, title: entry.label, className: `drawing-bar-btn ${settings.shape === entry.kind ? 'is-active' : ''}`, onClick: () => onChange({ ...settings, shape: entry.kind }) }, h(ShapeGlyph, { kind: entry.kind, color: 'currentColor' })))),
    h('div', { className: 'drawing-bar-group', role: 'radiogroup', 'aria-label': drawingControlsText.color, onKeyDown: radioKeys },
      ...penColors.map(entry => h('button', { key: entry.id, type: 'button', ...radio(color === entry.color), 'aria-label': entry.label, title: entry.label, className: `drawing-bar-swatch ${color === entry.color ? 'is-active' : ''}`, onClick: () => onChange({ ...settings, pen: { color: entry.color, width } }) },
        h('span', { className: 'drawing-bar-dot', style: { background: entry.color } }), h('span', { className: 'drawing-bar-label' }, entry.label)))),
    h('div', { className: 'drawing-bar-group', role: 'radiogroup', 'aria-label': drawingControlsText.width, onKeyDown: radioKeys },
      ...penWidths.map(entry => h('button', { key: entry.id, type: 'button', ...radio(width === entry.width), 'aria-label': entry.label, title: entry.label, className: `drawing-bar-btn ${width === entry.width ? 'is-active' : ''}`, onClick: () => onChange({ ...settings, pen: { color, width: entry.width } }) },
        h('span', { className: 'drawing-bar-weight', style: { height: strokePixels(entry.width), background: color } })))));
}

/**
 * The note of the mark just drawn, in the canvas's top-left corner so it covers nothing being drawn. It never takes
 * focus: drawing on is ignoring it. Enter saves the note, Escape or ✕ dismisses the panel; the mark is kept either way.
 */
export function MarkNotePanel({ markKey, initial = '', onSave, onClose }: { markKey: string; initial?: string; onSave(text: string): Promise<void>; onClose(): void }) {
  const [text, setText] = useState(initial), [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle'), [error, setError] = useState('');
  useEffect(() => { setText(initial); setState('idle'); setError(''); }, [markKey]);
  useEffect(() => { if (state !== 'saved') return; const timer = setTimeout(onClose, 1200); return () => clearTimeout(timer); }, [state]);
  const save = () => {
    if (state === 'saving' || text.trim() === initial.trim()) return;
    setState('saving'); setError('');
    void onSave(text.trim()).then(() => setState('saved'), failure => { setState('failed'); setError(failure instanceof Error ? errorMessage(failure) : drawingControlsText.noteFailed); });
  };
  return h('section', { className: 'mark-note-panel nodrag nopan nowheel', role: 'status', 'aria-label': drawingControlsText.newMark },
    h('header', {},
      h('strong', {}, state === 'saved' ? drawingControlsText.noteSaved : drawingControlsText.marked),
      h('small', {}, drawingControlsText.addedInput),
      h('button', { type: 'button', className: 'mark-note-close', 'aria-label': drawingControlsText.close, onClick: onClose }, '×')),
    state !== 'saved' && h('div', { className: 'mark-note-row' },
      h('input', { type: 'text', value: text, maxLength: MARK_TEXT_LIMIT, placeholder: drawingControlsText.notePlaceholder, 'aria-label': drawingControlsText.noteLabel, readOnly: state === 'saving',
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => setText(event.target.value),
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); save(); }
          if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        } }),
      h('button', { type: 'button', className: 'card-mini-btn is-primary', disabled: state === 'saving' || text.trim() === initial.trim(), onClick: save }, state === 'saving' ? drawingControlsText.saving : drawingControlsText.save)),
    error && h('small', { role: 'alert' }, error));
}
