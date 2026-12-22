// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useObjectOutlinePreference } from './object-outline-preference.js';
import { ObjectChip, ObjectOutlines, resolveMarkObjects, type ObjectRef } from './object-marks.js';
import { objectMarksText } from './object-marks.text.js';
import type { ViewCaptureRecord } from '@aimo/contracts/web';
import { rowsText } from './rows.text.js';
import { constraintText } from './constraint-authoring.text.js';
import { CanvasAuthorChip } from './conversation-controls.js';
import { canvasAuthor, canvasAuthorColor, markAuthorVisible, ALL_MARK_AUTHORS, type MarkAuthorVisibility, type MarkAuthorResolver } from './annotation-layer.js';
import { errorMessage } from './error-copy.js';
import { annotationOverlayText } from './annotation-overlay.text.js';
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation, ArtifactRef, Point2D } from '@aimo/contracts/web';
import { Tooltip } from '../ui/tooltip.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.js';
import { displayBox, markSummary, markText, MARK_DRAG_MIN, MARK_TEXT_LIMIT, newMarkId, outlineSpans, placeMarks, shapePoints as markShapePoints, thinStroke as thinMarkStroke, toDisplay, toSource, turn, unturn, type MarkTool, type QuarterTurn, type Size2D } from './annotation-layer.js';
import type { SymbolName } from '../ui/material-symbols.js';
import type { MarkCreation } from './annotation-edits.js';
import { shapePoints, spaceHeld, strokePixels, thinStroke, toSourcePoints, type DrawStyle, type ShapeKind } from './drawing.js';
import { MARK_KEYBOARD_ATTRIBUTE } from './keyboard-shortcuts.js';
import { DrawSurface, type DrawSurfaceProps } from './draw-surface.js';

/** How long a tap's dot waits for a second tap (a double-click opens the card instead of drawing two dots). */
const DOUBLE_TAP_MS = 300;
/** The exact version and page a mark is drawn on. */
export type MarkTarget = { artifactRef: ArtifactRef; pageId: string };
/**
 * A mark the user drew but has not named yet; nothing is saved until its text is. `creation` binds it
 * to the version and page shown at pointer-down and gives it one identity for every save attempt.
 */
type DrawnMark = { kind: 'point'; point: Point2D } | { kind: 'region'; first: Point2D; second: Point2D } | { kind: 'stroke'; points: Point2D[] };
export type PendingMark = DrawnMark & { creation?: MarkCreation; objectRefs?: ObjectRef[] };
/** What a drawn mark belongs to: the shown version and page and the preview source drawn from it; a change of either drops the mark. */
const targetKey = (target: MarkTarget | undefined, src: string): string => target ? `${target.artifactRef.artifactId}@${target.artifactRef.version}#${target.pageId} ${src}` : src;

/** Mark data a resource card carries besides the base card data. */
export type AnnotationCardData = {
  objectActions?: MarkObjectActions;
  /** The version and page the card shows, which a new mark is bound to. */
  markTarget?: MarkTarget;
  /** The card is in mark mode; `endMarking` leaves it. */
  marking?: boolean;
  endMarking?: () => void;
  /** Marks of the shown page in creation order (number = index + 1). */
  marks?: Annotation[];
  /** Pages of this version that carry marks (PDF cards). */
  markedPages?: number[];
  /** Present when the card can be marked: saves a named mark and makes the card an input. */
  saveMark?: (mark: PendingMark, text: string) => Promise<void>;
  editMark?: (mark: Annotation, text: string) => Promise<void>;
  removeMark?: (mark: Annotation) => Promise<void>;
  interjectMark?: (mark: Annotation, action?: 'constraint') => Promise<void>;
  markAuthor?: MarkAuthorResolver;
  /** A Rhino view capture card: restores the captured camera and selection in Rhino. */
  viewCapture?: { restore(): void; disabledReason?: string };
  /** Present when the card's picture can be drawn on: saves one stroke (source-page points) as a mark without text. */
  saveStroke?: (points: Point2D[], style: DrawStyle, target?: MarkTarget) => Promise<void>;
  /** pen or shape is active: a press on the picture draws instead of moving the card. */
  drawing?: CardDrawing;
};
/** The active drawing tool and its settings, as a card receives them. */
export type CardDrawing = { tool: 'pen'; style: DrawStyle } | { tool: 'shape'; style: DrawStyle; shape: ShapeKind };

/** The drawing tools of mark mode, in the order of the card's mark bar; `hint` says what a press does. */
export const markTools: readonly { tool: MarkTool; label: string; icon: SymbolName; hint: string }[] = [
  { tool: 'pin', label: '标记', icon: 'pin_drop', hint: '点击位置或拖出区域以标记（键盘：方向键移动，Enter 标记）' },
  { tool: 'pen', label: '画笔', icon: 'ink_pen', hint: '按住拖动自由绘制，松开后写说明' },
  { tool: 'rect', label: '矩形', icon: 'crop_square', hint: '拖出矩形，松开后写说明' },
  { tool: 'ellipse', label: '椭圆', icon: 'circle', hint: '拖出椭圆，松开后写说明' },
  { tool: 'arrow', label: '箭头', icon: 'north_east', hint: '从起点拖到要指的位置，松开后写说明' },
];

const percent = (value: number): string => `${Math.round(value * 10000) / 100}%`;
const pinLabel = (number: number, text: string | undefined, mark: Annotation): string => annotationOverlayText.annotation(number, text || markSummary(mark));

/** What can be done to a saved mark from the picture: edit its note, delete it (one undo step each). */
export interface MarkObjectActions {
  /** Show the existing outlines while inspecting a selected capture, as well as while marking. */
  inspect?: boolean;
  preferenceKey?: string;
  record?: ViewCaptureRecord;
  select?(objects: readonly ObjectRef[]): Promise<unknown>;
  remove?(mark: Annotation, objects: ObjectRef[]): Promise<void>;
  disabledReason?: string;
}
function SavedObjectChip({ mark, actions }: { mark: Annotation; actions?: MarkObjectActions }) {
  const [error, setError] = useState('');
  if (!actions) return null;
  const objects = mark.objectRefs;
  return h('span', {}, h(ObjectChip, { objects, record: actions.record, disabledReason: actions.disabledReason,
    onSelect: actions.select ? () => actions.select!(objects ?? []) : undefined,
    onRemove: actions.remove && objects ? id => { void actions.remove!(mark, objects.filter(object => object.id !== id)).catch(error => setError(errorMessage(error))); } : undefined }),
    error && h('small', { role: 'alert' }, error));
}
export type MarkActionHandlers = { objects?: MarkObjectActions; hover?: (mark?: Annotation) => void; authorOf?: MarkAuthorResolver; edit?: (mark: Annotation, text: string) => Promise<void>; remove?: (mark: Annotation) => Promise<void>; interject?: (mark: Annotation, action?: 'constraint') => Promise<void> };

/** Uses the existing mark-action channel; pointer and drawing ownership stay with the preview. */
function MarkConstraintAction({ mark, interject, busy, onError, onClose }: { mark: Annotation; interject: NonNullable<MarkActionHandlers['interject']>; busy: boolean; onError(message: string): void; onClose?(): void }) {
  return (mark.kind === 'stroke' || !!mark.objectRefs?.length) && h('button', { type: 'button', className: 'card-mini-btn', disabled: busy, onClick: () => { void interject(mark, 'constraint').then(onClose).catch(failure => onError(errorMessage(failure))); } }, constraintText.setConstraint);
}

/**
 * The numbered marks over one displayed page box: outlines in an SVG, numbers as focusable pins that show their text.
 * With handlers, a click on a pin, or on a line when `hitLines` (not while a drawing tool owns the picture), opens
 * the mark's actions beside its pin.
 */
export function AnnotationLayer({ marks, rotation, edit, remove, interject, objects, hover, hitLines = false, authors = ALL_MARK_AUTHORS, authorOf = canvasAuthor }: { marks: readonly Annotation[]; rotation: QuarterTurn; hitLines?: boolean; authors?: Readonly<MarkAuthorVisibility> } & MarkActionHandlers) {
  const [open, setOpen] = useState<string>();
  const visibleCount = marks.filter(mark => markAuthorVisible(mark, authors, authorOf)).length;
  if (!visibleCount) return null;
  const placed = placeMarks(marks, rotation), actionable = !!(edit || remove || interject);
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  const line = (points: readonly Point2D[]) => points.map(point => `${point.x},${point.y}`).join(' ');
  return h('div', { className: 'annotation-layer', 'aria-label': annotationOverlayText.annotationCount(visibleCount) },
    h('svg', { className: 'annotation-outlines', viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': true },
      ...placed.flatMap((mark, index) => {
        const saved = marks[index]!; if (!markAuthorVisible(saved, authors, authorOf) || mark.kind !== 'region' || saved.kind !== 'stroke') return [];
        return [h('polyline', { key: mark.annotationId, points: line(mark.points), vectorEffect: 'non-scaling-stroke', 'data-author': authorOf(saved), 'data-composition-role': 'notes', style: { stroke: canvasAuthorColor(authorOf(saved)), strokeWidth: strokePixels(saved.width) } }),
          // A wide transparent twin makes a thin line easy to hit; the pin's popover is the one that opens.
          ...(actionable && hitLines ? [h('polyline', { key: `${mark.annotationId}-hit`, className: 'annotation-hit nodrag nopan', 'data-mark-hit': mark.number, points: line(mark.points), vectorEffect: 'non-scaling-stroke', onPointerDown: stop, onDoubleClick: stop, onClick: (event: React.MouseEvent) => { event.stopPropagation(); setOpen(mark.annotationId); }, onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); setOpen(mark.annotationId); } })] : [])];
      })),
    ...placed.map((mark, index) => {
      const at = mark.kind === 'point' ? mark.at : mark.label, text = mark.text, saved = marks[index]!;
      if (!markAuthorVisible(saved, authors, authorOf)) return null;
      const author = authorOf(saved);
      const pin = h('button', { type: 'button', className: `annotation-pin ${mark.kind === 'region' ? 'is-region' : 'is-point'} nodrag nopan`, style: { left: percent(at.x), top: percent(at.y), '--mark-color': canvasAuthorColor(author) } as React.CSSProperties, 'aria-label': pinLabel(mark.number, text, saved), 'data-mark': mark.number, onMouseEnter: () => hover?.(saved), onMouseLeave: () => hover?.(), onFocus: () => hover?.(saved), onBlur: () => hover?.(), 'data-author': author, 'data-composition-role': 'notes', onContextMenu: (event: React.MouseEvent) => { event.stopPropagation(); if (actionable) { event.preventDefault(); setOpen(mark.annotationId); } }, onPointerDown: stop, onDoubleClick: stop, ...(actionable ? { 'aria-haspopup': 'dialog' as const } : {}) }, String(mark.number), h('span', { className: `annotation-label${at.x > .7 ? ' is-left' : ''}` }, h(CanvasAuthorChip, { author }), text && h('span', {}, Array.from(text).slice(0, 40).join(''))));
      if (!actionable) return h(Tooltip, { key: mark.annotationId, content: text || markSummary(saved) }, pin);
      const shown = open === mark.annotationId;
      return h(Popover, { key: mark.annotationId, open: shown, onOpenChange: (next: boolean) => setOpen(next ? mark.annotationId : undefined) },
        h(Tooltip, { content: text || markSummary(saved) }, h(PopoverTrigger, { asChild: true }, pin)),
        shown && h(PopoverContent, { hideWhenDetached: true, className: 'mark-actions-popover nodrag nopan nowheel', 'aria-label': annotationOverlayText.annotation2(mark.number), onPointerDown: stop, onClick: stop, onDoubleClick: stop },
          h(MarkActions, { mark: saved, number: mark.number, authorOf, objects, ...(edit ? { edit } : {}), ...(remove ? { remove } : {}), ...(interject ? { interject } : {}), close: () => setOpen(undefined) })));
    }));
}

/** Delete or Backspace outside a text field deletes the mark whose actions are open. */
export const deletesMark = (key: string, inTextField: boolean): boolean => !inTextField && (key === 'Delete' || key === 'Backspace');

/** One mark's actions: its note, Edit note and Delete. Delete/Backspace deletes it; a failure is shown and the mark stays. */
export function MarkActions({ mark, number, edit, remove, interject, objects, close, authorOf = canvasAuthor }: { mark: Annotation; number: number; close(): void } & MarkActionHandlers) {
  // Editing works on a snapshot taken when it starts, so a board refresh meanwhile is reported by the save, never overwritten.
  const [editing, setEditing] = useState<Annotation>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const erase = (): void => {
    if (!remove || busy) return;
    setBusy(true); setError('');
    void remove(mark).then(close, failure => { setError(failure instanceof Error ? errorMessage(failure) : annotationOverlayText.annotationWasNotDeletedPleaseRetry); setBusy(false); });
  };
  if (editing && edit) return h('div', { className: 'mark-actions' },
    h(MarkTextPrompt, { initial: editing.text ?? '', label: annotationOverlayText.editAnnotation(number), onSave: async text => { await edit(editing, text); close(); }, onCancel: () => setEditing(undefined) }));
  return h('div', { className: 'mark-actions', onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!deletesMark(event.key, target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) return;
    event.preventDefault(); event.stopPropagation(); erase();
  } },
    h('strong', {}, annotationOverlayText.annotation2(number)), h(CanvasAuthorChip, { author: authorOf(mark) }),
    h('p', { className: mark.text ? undefined : 'is-empty' }, mark.text || annotationOverlayText.noNote),
    h(SavedObjectChip, { mark, actions: objects }),
    h('div', { className: 'mark-actions-buttons' },
      h('button', { type: 'button', className: 'card-mini-btn', disabled: busy, onClick: close }, rowsText.keepMark),
      interject && h('button', { type: 'button', className: 'card-mini-btn', disabled: busy || !mark.text?.trim(), onClick: () => { if (busy) return; setBusy(true); setError(''); void interject(mark).then(close, failure => { setError(errorMessage(failure)); setBusy(false); }); } }, rowsText.interjectMark),
      interject && h(MarkConstraintAction, { mark, interject, busy, onError: setError, onClose: close }),
      edit && h('button', { type: 'button', className: 'card-mini-btn', disabled: busy, onClick: () => { setError(''); setEditing(structuredClone(mark)); } }, mark.text ? annotationOverlayText.editNote : annotationOverlayText.addNote),
      remove && h('button', { type: 'button', className: 'card-mini-btn is-destructive', disabled: busy, 'aria-keyshortcuts': 'Delete', autoFocus: true, onClick: erase }, busy ? annotationOverlayText.deleting : annotationOverlayText.delete)),
    error && h('small', { role: 'alert' }, error));
}

/** Enter saves (Shift+Enter is a new line, an input method keeps its keys); Escape cancels. */
export function markPromptKey(key: string, shiftKey: boolean, composing: boolean): 'save' | 'cancel' | undefined {
  if (composing) return undefined;
  if (key === 'Escape') return 'cancel';
  return key === 'Enter' && !shiftKey ? 'save' : undefined;
}
/** Tab stays inside the prompt: from the last control to the first, and back with Shift. */
/** Every Tab inside the prompt moves focus itself, so focusing never scrolls the zoomed canvas behind it. */
export function trappedFocus<T>(controls: readonly T[], active: T | null, backwards: boolean): T | undefined {
  if (!controls.length) return undefined;
  const index = active === null ? -1 : controls.indexOf(active);
  if (index < 0) return backwards ? controls.at(-1) : controls[0];
  return controls[(index + (backwards ? -1 : 1) + controls.length) % controls.length];
}
/** A failure after which the mark is already saved; the prompt then only retries attaching it as an input. */
const savedFailure = (failure: unknown): boolean => !!failure && typeof failure === 'object' && (failure as { saved?: unknown }).saved === true;

/**
 * The in-place text prompt of a new or edited mark. Escape anywhere in it cancels, Tab stays inside it,
 * and closing returns focus to whatever had it when the prompt opened.
 */
export function MarkTextPrompt({ children, initial = '', label = annotationOverlayText.annotationText, style, onSave, onCancel }: { children?: React.ReactNode; initial?: string; label?: string; style?: React.CSSProperties; onSave(text: string): Promise<void>; onCancel(): void }) {
  const [text, setText] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  // Read at first render: by the time effects run, the textarea's autoFocus has already taken focus.
  const [opener] = useState(() => ({ current: typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null }));
  const dialog = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    // The opener may have stopped being focusable (a preview frame leaves mark mode): its focusable ancestor, the card, gets focus.
    return () => { const element = opener.current; if (!element?.isConnected || typeof element.focus !== 'function') return; (element.matches('[tabindex], button, textarea, input, select, a[href]') ? element : element.closest<HTMLElement>('[tabindex]') ?? element).focus({ preventScroll: true }); };
  }, []);
  const valid = !!markText(text);
  const save = (): void => {
    const value = markText(text); if (!value || busy) { if (!value) setError(annotationOverlayText.enterAnAnnotationOf1Characters(MARK_TEXT_LIMIT)); return; }
    // A button that is about to be disabled would drop focus out of the prompt: the text (read-only while saving) keeps it.
    const active = typeof document === 'undefined' ? null : document.activeElement;
    if (active?.tagName === 'BUTTON' && dialog.current?.contains(active)) (field.current ?? dialog.current).focus({ preventScroll: true });
    setBusy(true); setError('');
    void onSave(value).catch(failure => { if (savedFailure(failure)) setSaved(true); setError(failure instanceof Error ? errorMessage(failure) : annotationOverlayText.annotationWasNotSavedPleaseRetry); setBusy(false); });
  };
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  // The dialog itself is focusable (-1) so that focus has somewhere to stay inside it whatever is disabled.
  return h('div', { ref: dialog, className: 'mark-text-prompt nodrag nopan nowheel', role: 'dialog', 'aria-label': label, 'aria-busy': busy || undefined, tabIndex: -1, style, onPointerDown: stop, onPointerUp: stop, onClick: stop, onDoubleClick: stop,
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) onCancel(); return; }
      if (event.key !== 'Tab') return;
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('textarea, button, input, select')].filter(element => !(element as HTMLButtonElement).disabled);
      if (!controls.length) { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); return; }
      const next = trappedFocus(controls, document.activeElement as HTMLElement | null, event.shiftKey);
      if (next) { event.preventDefault(); next.focus({ preventScroll: true }); }
    } },
    children,
    // Read-only, not disabled, while saving: a disabled field would lose focus to the page behind the prompt.
    h('textarea', { ref: field, 'aria-label': label, value: text, maxLength: MARK_TEXT_LIMIT + 200, rows: 2, placeholder: annotationOverlayText.describeTheChangesNeededHere, readOnly: saved || busy,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setText(event.target.value),
      onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (markPromptKey(event.key, event.shiftKey, event.nativeEvent.isComposing) !== 'save') return;
        event.preventDefault(); event.stopPropagation(); save();
      } }),
    h('div', { className: 'mark-text-prompt-actions' },
      h('small', { className: text.trim().length > MARK_TEXT_LIMIT ? 'is-over' : '' }, annotationOverlayText.textCounter(text.trim().length, MARK_TEXT_LIMIT)),
      h('button', { type: 'button', className: 'card-mini-btn', disabled: busy, onClick: onCancel }, saved ? annotationOverlayText.close : annotationOverlayText.cancel),
      h('button', { type: 'button', className: 'card-mini-btn is-primary', disabled: busy || !valid, onClick: save }, busy ? annotationOverlayText.saving : saved ? annotationOverlayText.retryAsInput : annotationOverlayText.save)),
    error && h('small', { role: 'alert' }, error));
}

/** Where the prompt opens: beside the mark, kept inside the frame. */
export function promptPlacement(at: { x: number; y: number }): React.CSSProperties {
  return { left: `clamp(4px, calc(${percent(at.x)} - 110px), calc(100% - 224px))`, ...(at.y > .5 ? { bottom: `calc(${percent(1 - at.y)} + 10px)` } : { top: `calc(${percent(at.y)} + 10px)` }) };
}

/** One arrow-key step of the keyboard mark cursor, in displayed-box fractions (Shift: a larger step). */
export function moveMarkCursor(point: Point2D, key: string, large: boolean, rotation: QuarterTurn): Point2D | undefined {
  const step = large ? .1 : .02, delta = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[key];
  if (!delta) return undefined;
  const shown = turn(point, rotation), clamp = (value: number) => Math.max(0, Math.min(1, value));
  return unturn({ x: clamp(shown.x + delta[0]), y: clamp(shown.y + delta[1]) }, rotation);
}

/**
 * A page preview drawn through `displayBox`: the image is turned inside a box of the turned page's
 * shape, so it is never clipped, and the marks are drawn in that same box. In mark mode a click or a
 * drag opens the text prompt at the mark: `tool` decides whether a drag is a box, a freehand line or a
 * shape, drawn live while the pointer moves; from the keyboard, arrow keys move a cursor and Enter marks it.
 * A drawn mark belongs to the version and page shown at pointer-down: when the shown page or source
 * changes, the unsaved mark is dropped and the image is measured again.
 */
export function AnnotatedPreview({ objectActions, src, alt, rotation, marks = [], marking = false, tool = 'pin', editMark, removeMark, interjectMark, markAuthor, authors, onAuthorsChange, page, markedPages = [], target, onMark, endMarking, drawing, onStroke, onDrawError, initialFrame, initialImage }: {
  objectActions?: MarkObjectActions;
  src: string; alt: string; rotation: QuarterTurn; marks?: readonly Annotation[]; marking?: boolean;
  /** A click on a saved mark opens its note with Edit note and Delete. */
  editMark?: MarkActionHandlers['edit']; removeMark?: MarkActionHandlers['remove']; interjectMark?: MarkActionHandlers['interject']; markAuthor?: MarkAuthorResolver;
  authors?: Readonly<MarkAuthorVisibility>; onAuthorsChange?: (authors: MarkAuthorVisibility) => void;
  tool?: MarkTool;
  page?: { current: number; count?: number }; markedPages?: readonly number[];
  /** The exact version and page shown; new marks are bound to it. */
  target?: MarkTarget;
  onMark?: (mark: PendingMark, text: string) => Promise<void>; endMarking?: () => void;
  /** pen or shape: a press on the picture draws; the stroke shows while it is drawn and while it saves. */
  drawing?: CardDrawing; onStroke?: (points: Point2D[], style: DrawStyle, target?: MarkTarget) => Promise<void>; onDrawError?: (error: unknown) => void;
  /** Known sizes for the first render (before measurement), e.g. in tests. */
  initialFrame?: Size2D; initialImage?: Size2D;
}) {
  const [showObjects, setShowObjects] = useObjectOutlinePreference(objectActions?.preferenceKey);
  const [hovered, setHovered] = useState<Annotation>();
  const [localAuthors, setLocalAuthors] = useState<MarkAuthorVisibility>({ ...ALL_MARK_AUTHORS });
  const visibleAuthors = authors ?? localAuthors, changeAuthors = onAuthorsChange ?? setLocalAuthors;
  const identity = targetKey(target, src);
  const frameRef = useRef<HTMLDivElement>(null), start = useRef<{ point: Point2D; identity: string; path: Point2D[] } | undefined>(undefined);
  const [frame, setFrame] = useState<Size2D | undefined>(initialFrame), [measured, setMeasured] = useState<Size2D & { src: string } | undefined>(initialImage && { ...initialImage, src });
  // Each entry into mark mode is a new session; a save that completes later finishes only the prompt of its own session.
  const session = useRef({ marking, id: 0 });
  if (session.current.marking !== marking) session.current = { marking, id: session.current.id + 1 };
  const [pending, setPending] = useState<{ mark: PendingMark; at: { x: number; y: number }; identity: string; session: number }>();
  const latest = useRef(pending); latest.current = pending;
  const [cursor, setCursor] = useState<{ point: Point2D; identity: string }>();
  // The outline of a drag in progress, drawn as the pointer moves.
  const [draft, setDraft] = useState<{ points: Point2D[]; identity: string }>();
  // The stroke being drawn (box fractions, as shown) and strokes whose save has not come back yet. A stroke belongs to
  // the pointer that began it and to the page, source and rotation shown then; a change of those drops it.
  const [stroke, setStroke] = useState<{ points: Point2D[]; style: DrawStyle; shape?: ShapeKind; size: Size2D; pointerId: number; identity: string; rotation: QuarterTurn; target?: MarkTarget }>();
  const [saving, setSaving] = useState<Array<{ id: number; points: Point2D[]; style: DrawStyle; identity: string; rotation: QuarterTurn }>>([]), saves = useRef(0);
  const draws = !!drawing && !!onStroke && !marking;
  // A tap's dot waits a moment: a second tap on the same spot turns the pair into the double-click that opens the card,
  // and no dot is drawn. A second press there that drags instead draws as usual, after the dot (paired until it lifts).
  const tapDot = useRef<{ timer: number; save(): void; x: number; y: number; paired?: boolean } | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(tapDot.current?.timer), []);
  useLayoutEffect(() => {
    const element = frameRef.current; if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => { const width = element.clientWidth, height = element.clientHeight; setFrame(current => current?.width === width && current.height === height ? current : { width, height }); };
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (!marking) { setPending(undefined); setCursor(undefined); setDraft(undefined); } else frameRef.current?.focus({ preventScroll: true }); }, [marking]);
  useEffect(() => { setPending(undefined); setCursor(undefined); setDraft(undefined); setStroke(undefined); start.current = undefined; window.clearTimeout(tapDot.current?.timer); tapDot.current = undefined; }, [identity, rotation]);
  // Only what belongs to the shown page and source counts, even before the effects above have run.
  const image = measured?.src === src ? measured : undefined, live = pending?.identity === identity ? pending : undefined, keyCursor = marking && cursor?.identity === identity ? cursor.point : undefined;
  const box = frame && image ? displayBox(frame, image, rotation) : undefined, turned = rotation === 90 || rotation === 270;
  const sourcePoint = (event: React.PointerEvent<HTMLDivElement>): Point2D | undefined => {
    const rect = event.currentTarget.getBoundingClientRect(), natural = image ?? (() => { const value = event.currentTarget.querySelector('img'); return value?.naturalWidth ? { width: value.naturalWidth, height: value.naturalHeight } : undefined; })();
    return natural && toSource({ width: rect.width, height: rect.height }, natural, { x: event.clientX - rect.left, y: event.clientY - rect.top }, rotation);
  };
  const shownAt = (point: Point2D): { x: number; y: number } => {
    const at = frame && image ? toDisplay(frame, image, point, rotation) : undefined;
    return at && frame ? { x: at.x / frame.width, y: at.y / frame.height } : { x: .5, y: .5 };
  };
  const open = (mark: DrawnMark, end: Point2D) => {
    const bound: PendingMark = { ...mark, objectRefs: resolveMarkObjects(mark, objectActions?.record), ...(target ? { creation: { annotationId: newMarkId(), target: structuredClone(target) } } : {}) };
    setPending({ mark: bound, at: shownAt(end), identity, session: session.current.id });
  };
  /**
   * A save finished: close its prompt and leave mark mode, but only if that prompt is still the open one. By then the
   * card may show another page or source, or mark mode may have been left and entered again, with a newer prompt open.
   */
  const saved = (opened: NonNullable<typeof pending>): void => {
    const now = latest.current, id = opened.mark.creation?.annotationId;
    if (!now || (id ? now.mark.creation?.annotationId !== id : now.mark !== opened.mark) || now.session !== opened.session || session.current.id !== opened.session) return;
    setPending(undefined); endMarking?.();
  };
  /** What a drag from `first` along `path` draws with the current tool; undefined while it is still a click. */
  const drawn = (first: Point2D, path: readonly Point2D[]): DrawnMark | undefined => {
    const end = path.at(-1) ?? first;
    if (tool === 'pen') { const points = thinMarkStroke([first, ...path]); return points.length > 1 && outlineSpans(points) ? { kind: 'stroke', points } : undefined; }
    if (Math.hypot(first.x - end.x, first.y - end.y) <= MARK_DRAG_MIN) return undefined;
    return tool === 'pin' || tool === 'rect' ? { kind: 'region', first, second: end } : { kind: 'stroke', points: markShapePoints(tool, first, end, image ? image.width / image.height : 1) };
  };
  const outline = (mark: DrawnMark | undefined): Point2D[] | undefined => !mark || mark.kind === 'point' ? undefined : mark.kind === 'stroke' ? mark.points : markShapePoints('rect', mark.first, mark.second);
  const shownDraft = marking && !live && draft?.identity === identity ? draft.points : undefined;
  /** Where a pointer is on the picture as shown (box fractions; outside 0..1 beyond its edges), and the shown size in pixels. */
  const boxPoint = (event: React.PointerEvent<HTMLDivElement>): { point: Point2D; size: Size2D } | undefined => {
    const rect = event.currentTarget.getBoundingClientRect(), natural = image ?? (() => { const value = event.currentTarget.querySelector('img'); return value?.naturalWidth ? { width: value.naturalWidth, height: value.naturalHeight } : undefined; })();
    const shown = natural && displayBox({ width: rect.width, height: rect.height }, natural, rotation); if (!shown) return undefined;
    return { point: { x: (event.clientX - rect.left - shown.left) / shown.width, y: (event.clientY - rect.top - shown.top) / shown.height }, size: { width: shown.width, height: shown.height } };
  };
  const drawnPoints = (value: NonNullable<typeof stroke>): Point2D[] | undefined => {
    const [first, last] = [value.points[0]!, value.points.at(-1)!];
    if (!value.shape) return value.points;
    return Math.hypot((last.x - first.x) * value.size.width, (last.y - first.y) * value.size.height) < 4 ? undefined : shapePoints(value.shape, first, last, value.size);
  };
  /** Saves the stroke just drawn; it stays drawn until the save returns, so it never blinks out. */
  const finishStroke = (): void => {
    const done = stroke, paired = tapDot.current?.paired ? tapDot.current : undefined; setStroke(undefined);
    if (paired) tapDot.current = undefined;
    if (!done || !onStroke || done.identity !== identity || done.rotation !== rotation) return;
    const drawn = drawnPoints(done); if (!drawn) { paired?.save(); return; }
    const points = done.shape ? drawn : thinStroke(drawn), save = () => {
      const id = ++saves.current;
      setSaving(list => [...list, { id, points, style: done.style, identity: done.identity, rotation: done.rotation }]);
      void onStroke(toSourcePoints(points, done.rotation), done.style, done.target).catch(error => onDrawError?.(error)).finally(() => setSaving(list => list.filter(entry => entry.id !== id)));
    };
    const tap = !done.shape && points.every(point => Math.hypot((point.x - points[0]!.x) * done.size.width, (point.y - points[0]!.y) * done.size.height) < 4);
    if (tap && paired) return;
    paired?.save();
    if (tap) {
      const at = { x: points[0]!.x * done.size.width, y: points[0]!.y * done.size.height };
      tapDot.current = { ...at, save, timer: window.setTimeout(() => { tapDot.current = undefined; save(); }, DOUBLE_TAP_MS) };
      return;
    }
    save();
  };
  const liveLines = [...saving.filter(entry => entry.identity === identity && entry.rotation === rotation).map(entry => ({ key: `saving-${entry.id}`, points: entry.points, style: entry.style })), ...(stroke ? [{ key: 'live', points: drawnPoints(stroke) ?? [], style: stroke.style }] : [])].filter(line => line.points.length);
  const others = markedPages.filter(value => value !== page?.current);
  const showPill = !!page && ((page.count ?? 1) > 1 || others.length > 0);
  return h('div', {
    ref: frameRef, className: `design-preview-frame ${marking ? 'is-marking nodrag' : draws ? 'is-drawing nodrag' : ''}`, ...(marking ? { tabIndex: 0, [MARK_KEYBOARD_ATTRIBUTE]: '' } : {}),
    ...(marking ? { 'aria-label': annotationOverlayText.clickOrDragARegionToAnnotate(alt) } : {}),
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      // A waiting dot is saved at once, unless this press is on the same spot: then it waits for the press to lift.
      const pending = tapDot.current;
      if (pending) { window.clearTimeout(pending.timer); tapDot.current = undefined; }
      // Space held: the press pans the canvas, as everywhere else. One stroke at a time.
      if (draws && event.button === 0 && !spaceHeld() && !stroke) {
        const at = boxPoint(event); if (!at || at.point.x < 0 || at.point.x > 1 || at.point.y < 0 || at.point.y > 1) { pending?.save(); return; }
        if (pending && Math.hypot(at.point.x * at.size.width - pending.x, at.point.y * at.size.height - pending.y) < 8) tapDot.current = { ...pending, paired: true };
        else pending?.save();
        event.stopPropagation(); event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId);
        setStroke({ points: [at.point], style: drawing!.style, ...(drawing!.tool === 'shape' ? { shape: drawing!.shape } : {}), size: at.size, pointerId: event.pointerId, identity, rotation, ...(target ? { target: structuredClone(target) } : {}) });
        return;
      }
      pending?.save();
      if (!marking || live) return;
      event.stopPropagation(); event.currentTarget.setPointerCapture?.(event.pointerId);
      const point = sourcePoint(event); start.current = point && { point, identity, path: [] };
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      if (stroke && event.pointerId === stroke.pointerId) {
        const at = boxPoint(event); if (!at) return;
        event.stopPropagation();
        setStroke(current => current && { ...current, points: current.shape ? [current.points[0]!, at.point] : [...current.points, at.point] });
        return;
      }
      const drag = start.current; if (!marking || live || !drag || drag.identity !== identity) return;
      const point = sourcePoint(event); if (!point) return;
      drag.path.push(point);
      const points = outline(drawn(drag.point, drag.path));
      setDraft(points ? { points, identity } : undefined);
    },
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => {
      if (!stroke || event.pointerId !== stroke.pointerId) return;
      setStroke(undefined); const paired = tapDot.current?.paired ? tapDot.current : undefined; if (paired) { tapDot.current = undefined; paired.save(); }
    },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
      if (stroke) { if (event.pointerId === stroke.pointerId) { event.stopPropagation(); finishStroke(); } return; }
      if (!marking || live) return;
      event.stopPropagation();
      const drag = start.current?.identity === identity ? start.current : undefined, end = sourcePoint(event) ?? drag?.path.at(-1); start.current = undefined; setDraft(undefined);
      if (!drag || !end) return;
      open(drawn(drag.point, [...drag.path, end]) ?? { kind: 'point', point: end }, end);
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!marking || live || event.target !== event.currentTarget) return;
      // Until the page is measured the keys do nothing, but they are still the cursor's, not a move of the card.
      if (!box) { if (event.key.startsWith('Arrow') || event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); } return; }
      const point = keyCursor ?? { x: .5, y: .5 };
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); open({ kind: 'point', point }, point); return; }
      const next = moveMarkCursor(point, event.key, event.shiftKey, rotation);
      if (next) { event.preventDefault(); event.stopPropagation(); setCursor({ point: next, identity }); }
    },
  },
    h('div', { className: 'annotation-box', style: box ? { left: box.left, top: box.top, width: box.width, height: box.height } : { inset: 0 } },
      h('img', { src, alt, draggable: false, onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => { const { naturalWidth: width, naturalHeight: height } = event.currentTarget; if (width && height) setMeasured(current => current?.src === src && current.width === width && current.height === height ? current : { width, height, src }); },
        style: box ? { width: turned ? box.height : box.width, height: turned ? box.width : box.height, transform: `translate(-50%, -50%) rotate(${rotation}deg)`, pointerEvents: marking ? 'auto' : 'none', userSelect: 'none' }
          : { width: '100%', height: '100%', objectFit: 'contain', transform: `translate(-50%, -50%) rotate(${rotation}deg)`, visibility: image ? 'visible' : 'hidden', pointerEvents: 'none' } }),
      box && (marking || objectActions?.inspect) && h(ObjectOutlines, { record: objectActions?.record, rotation, visible: showObjects, resolved: live?.mark.objectRefs ?? hovered?.objectRefs ?? (hovered ? resolveMarkObjects(hovered, objectActions?.record) : undefined) }),
      box && h(AnnotationLayer, { objects: objectActions, hover: setHovered, marks, rotation, authors: visibleAuthors, authorOf: markAuthor, ...(interjectMark ? { interject: interjectMark } : {}), ...(editMark ? { edit: editMark } : {}), ...(removeMark ? { remove: removeMark } : {}), hitLines: !draws && !marking }),
      box && liveLines.length > 0 && h('svg', { className: 'annotation-outlines is-live', viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': true },
        ...liveLines.map(line => h('polyline', { key: line.key, points: line.points.map(point => `${point.x},${point.y}`).join(' '), vectorEffect: 'non-scaling-stroke', style: { stroke: line.style.color, strokeWidth: strokePixels(line.style.width) } }))),
      box && (() => {
        const points = shownDraft ?? (live?.mark.kind === 'stroke' ? live.mark.points : undefined);
        return points && h('svg', { className: 'annotation-outlines is-pending', viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': true },
          h('polyline', { points: points.map(point => turn(point, rotation)).map(point => `${point.x},${point.y}`).join(' '), vectorEffect: 'non-scaling-stroke' }));
      })(),
      box && !live && keyCursor && (() => { const at = turn(keyCursor, rotation); return h('span', { className: 'annotation-pin is-pending is-cursor', style: { left: percent(at.x), top: percent(at.y) }, 'aria-hidden': true }); })(),
      box && live && (() => {
        const mark = live.mark;
        if (mark.kind === 'point') { const at = turn(mark.point, rotation); return h('span', { className: 'annotation-pin is-pending', style: { left: percent(at.x), top: percent(at.y) }, 'aria-hidden': true }); }
        if (mark.kind === 'stroke') return null;
        const a = turn(mark.first, rotation), b = turn(mark.second, rotation);
        return h('span', { className: 'annotation-region is-pending', 'aria-hidden': true, style: { left: percent(Math.min(a.x, b.x)), top: percent(Math.min(a.y, b.y)), width: percent(Math.abs(a.x - b.x)), height: percent(Math.abs(a.y - b.y)) } });
      })()),
    marking && objectActions && h('label', { className: 'object-outline-toggle nodrag nopan', onPointerDown: (event: React.PointerEvent) => event.stopPropagation() }, h('input', { type: 'checkbox', checked: showObjects, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setShowObjects(event.target.checked); } }), objectMarksText.showObjects),
    marks.length > 0 && h(MarkAuthorFilters, { authors: visibleAuthors, onChange: changeAuthors }),
    showPill && h('div', { className: 'card-preview-page-pill nodrag' }, page!.count && page!.count > 1 ? annotationOverlayText.pageProgress(page!.current, page!.count) : annotationOverlayText.page(page!.current),
      others.length > 0 && h('span', { className: 'card-page-marks', title: annotationOverlayText.annotationsOn(others.join(annotationOverlayText.listSeparator)) }, annotationOverlayText.annotationsOn2(others.slice(0, 3).join(annotationOverlayText.listSeparator), others.length > 3 ? '…' : ''))),
    live && onMark && h(MarkTextPrompt, { key: live.mark.creation?.annotationId ?? JSON.stringify(live.mark), label: live.mark.kind !== 'point' ? annotationOverlayText.regionAnnotationText : annotationOverlayText.annotationText, style: promptPlacement(live.at),
      children: objectActions && h(ObjectChip, { objects: live.mark.objectRefs, record: objectActions.record, disabledReason: objectActions.disabledReason, onSelect: objectActions.select ? () => objectActions.select!(live.mark.objectRefs ?? []) : undefined, onRemove: id => setPending(current => current ? { ...current, mark: { ...current.mark, objectRefs: current.mark.objectRefs?.filter(object => object.id !== id) } } : current) }),
      onSave: async text => { const opened = live; await onMark(opened.mark, text); saved(opened); },
      onCancel: () => { setPending(undefined); endMarking?.(); } }),
  );
}

/**
 * The marks of the shown page with their numbers: edit a mark's text or delete it. Editing works on a
 * snapshot taken when it starts, so a board refresh meanwhile cannot change what the save expects; a
 * changed mark is then reported by the save instead of overwritten. Closing the editor refocuses its Edit button.
 */
export function MarkList({ marks, edit, remove, interject, objects, authors = ALL_MARK_AUTHORS, authorOf = canvasAuthor }: { marks: readonly Annotation[]; authors?: Readonly<MarkAuthorVisibility> } & MarkActionHandlers) {
  const [editing, setEditing] = useState<{ mark: Annotation; number: number }>(), [busy, setBusy] = useState<string>(), [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const close = (annotationId: string): void => {
    setEditing(undefined);
    const refocus = () => [...list.current?.querySelectorAll<HTMLElement>('[data-mark-edit]') ?? []].find(element => element.dataset.markEdit === annotationId)?.focus({ preventScroll: true });
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(refocus); else refocus();
  };
  if (!marks.length && !editing) return h('p', { className: 'mark-list-empty' }, annotationOverlayText.noAnnotationsOnThisPageYet);
  return h('div', { className: 'mark-list', ref: list },
    h('ol', {}, ...marks.map((mark, index) => !markAuthorVisible(mark, authors, authorOf) ? null : h('li', { key: mark.annotationId, 'data-mark': index + 1 },
      h('span', { className: 'annotation-pin is-static', style: { '--mark-color': canvasAuthorColor(authorOf(mark)) } as React.CSSProperties, 'aria-hidden': true }, String(index + 1)),
      editing?.mark.annotationId === mark.annotationId && edit
        ? h(MarkTextPrompt, { initial: editing.mark.text ?? '', label: annotationOverlayText.editAnnotation(editing.number), onSave: async text => { await edit(editing.mark, text); close(mark.annotationId); }, onCancel: () => close(mark.annotationId) })
        : h('div', { className: 'mark-list-body' },
          h(CanvasAuthorChip, { author: authorOf(mark) }), h('p', {}, mark.text || annotationOverlayText.noText),
          h('small', {}, markSummary(mark)), h(SavedObjectChip, { mark, actions: objects }),
          h('div', { className: 'mark-list-actions' },
            interject && h('button', { type: 'button', className: 'card-mini-btn', disabled: !!busy || !mark.text?.trim(), onClick: () => { setBusy(mark.annotationId); setError(''); void interject(mark).catch(failure => setError(errorMessage(failure))).finally(() => setBusy(undefined)); } }, rowsText.interjectMark),
            interject && h(MarkConstraintAction, { mark, interject, busy: !!busy, onError: setError }),
            edit && h('button', { type: 'button', className: 'card-mini-btn', 'data-mark-edit': mark.annotationId, disabled: !!busy, onClick: () => { setError(''); setEditing({ mark: structuredClone(mark), number: index + 1 }); } }, annotationOverlayText.edit),
            remove && h('button', { type: 'button', className: 'card-mini-btn is-destructive', disabled: !!busy, 'aria-label': annotationOverlayText.deleteAnnotation(index + 1), onClick: () => { setBusy(mark.annotationId); setError(''); void remove(mark).catch(failure => setError(failure instanceof Error ? errorMessage(failure) : annotationOverlayText.annotationWasNotDeletedPleaseRetry)).finally(() => setBusy(undefined)); } }, busy === mark.annotationId ? annotationOverlayText.deleting : annotationOverlayText.delete)))))),
    editing && !marks.some(mark => mark.annotationId === editing.mark.annotationId) && h('p', { role: 'alert' }, annotationOverlayText.anotherEditorDeletedAnnotationYourChangesWere(editing.number)),
    error && h('small', { role: 'alert' }, error));
}

/** The mark count on a card header; it opens the page's mark list. */
export function MarkCountBadge({ marks, edit, remove, interject, objects, authors = ALL_MARK_AUTHORS, onAuthorsChange, authorOf }: { marks: readonly Annotation[]; authors?: Readonly<MarkAuthorVisibility>; onAuthorsChange?: (authors: MarkAuthorVisibility) => void } & MarkActionHandlers) {
  if (!marks.length) return null;
  return h(Popover, {},
    h(PopoverTrigger, { asChild: true }, h('button', { type: 'button', className: 'card-mark-badge nodrag', 'aria-label': annotationOverlayText.openAnnotationList(marks.length), onClick: (event: React.MouseEvent) => event.stopPropagation(), onDoubleClick: (event: React.MouseEvent) => event.stopPropagation() }, annotationOverlayText.annotation2(marks.length))),
    h(PopoverContent, { hideWhenDetached: true, className: 'mark-list-popover nodrag nopan nowheel', onPointerDown: (event: React.PointerEvent) => event.stopPropagation() },
      h('strong', {}, annotationOverlayText.annotationsOnThisPage), onAuthorsChange && h(MarkAuthorFilters, { authors, onChange: onAuthorsChange }), h(MarkList, { marks, authors, authorOf, objects, ...(interject ? { interject } : {}), ...(edit ? { edit } : {}), ...(remove ? { remove } : {}) })));
}


/** Display filters change neither the board record nor the inputs frozen for execution. */
export function MarkAuthorFilters({ authors, onChange }: { authors: Readonly<MarkAuthorVisibility>; onChange(authors: MarkAuthorVisibility): void }) {
  return h('fieldset', { className: 'mark-author-filters nodrag nopan', 'aria-label': rowsText.annotationAuthors, onPointerDown: (event: React.PointerEvent) => event.stopPropagation(), onClick: (event: React.MouseEvent) => event.stopPropagation(), onDoubleClick: (event: React.MouseEvent) => event.stopPropagation() },
    ...(['human', 'agent'] as const).map(author => h('label', { key: author }, h('input', { type: 'checkbox', checked: authors[author], onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange({ ...authors, [author]: event.target.checked }) }), author === 'agent' ? rowsText.showAgentMarks : rowsText.showHumanMarks)));
}


/** Static HTML/SVG/model bodies use the same annotation layer and author controls as image/PDF previews. */
export function AnnotatedContent({ content, marks, authors = ALL_MARK_AUTHORS, onAuthorsChange, title, drawing, onStroke, onDrawError, marking, target, onMark, endMarking, ...actions }: {
  content: React.ReactNode; marks: readonly Annotation[]; authors?: Readonly<MarkAuthorVisibility>; onAuthorsChange?: (authors: MarkAuthorVisibility) => void;
} & MarkActionHandlers & DrawSurfaceProps) {
  const host = useRef<HTMLDivElement>(null), [box, setBox] = useState<{ left: number; top: number; width: number; height: number }>();
  useLayoutEffect(() => {
    const container = host.current; if (!container) return;
    const measure = () => {
      const surface = container.querySelector<HTMLElement>('img,iframe,canvas') ?? container;
      const bounds = container.getBoundingClientRect(), rect = surface.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const scaleX = container.clientWidth / bounds.width, scaleY = container.clientHeight / bounds.height;
      const size = { width: rect.width * scaleX, height: rect.height * scaleY };
      const image = surface instanceof HTMLImageElement && surface.naturalWidth ? displayBox(size, { width: surface.naturalWidth, height: surface.naturalHeight }, 0) : undefined;
      const next = { left: (rect.left - bounds.left) * scaleX + (image?.left ?? 0), top: (rect.top - bounds.top) * scaleY + (image?.top ?? 0), width: image?.width ?? size.width, height: image?.height ?? size.height };
      setBox(previous => previous && Object.keys(next).every(key => Math.abs(next[key as keyof typeof next] - previous[key as keyof typeof next]) < .5) ? previous : next);
    };
    measure(); const resize = new ResizeObserver(measure), mutation = new MutationObserver(measure);
    resize.observe(container); mutation.observe(container, { childList: true, subtree: true }); container.addEventListener('load', measure, true);
    return () => { resize.disconnect(); mutation.disconnect(); container.removeEventListener('load', measure, true); };
  }, [content]);
  return h('div', { className: 'annotation-content', ref: host }, content,
    h('div', { className: 'annotation-content-layer', style: box ?? { inset: 0 } }, h(AnnotationLayer, { marks, authors, rotation: 0, hitLines: true, ...actions })),
    onAuthorsChange && h(MarkAuthorFilters, { authors, onChange: onAuthorsChange }),
    // The drawing surface covers the same measured box, above any frame or 3D view, while a tool is on.
    (drawing || marking) && h('div', { className: 'annotation-content-draw', style: box ?? { inset: 0 } }, h(DrawSurface, { title, drawing, onStroke, onDrawError, marking, target, onMark, endMarking })));
}
