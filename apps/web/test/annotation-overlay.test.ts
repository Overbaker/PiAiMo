// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, createElement as h, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Annotation } from '@aimo/contracts/web';
import { TooltipProvider } from '../src/ui/tooltip.js';
import { shapePoints, thinStroke, outlineBounds, MARK_POINTS_LIMIT } from '../src/design-canvas/annotation-layer.js';
import { markExtent } from '../src/design-canvas/annotation-edits.js';
import { AnnotatedContent, AnnotatedPreview, AnnotationLayer, MarkAuthorFilters, MarkActions, deletesMark, MarkCountBadge, MarkList, MarkTextPrompt, markPromptKey, moveMarkCursor, trappedFocus, type MarkTarget, type PendingMark } from '../src/design-canvas/annotation-overlay.js';

const render = (element: ReactElement): string => renderToStaticMarkup(h(TooltipProvider, { children: element }));
const base = { artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized' as const, width: 1, height: 1 }, color: '#b95736' }; // color-literal-ok: test data
const point: Annotation = { ...base, annotationId: 'mark:0000000001:a', kind: 'text', position: { x: .25, y: .5 }, text: '窗洞改成落地窗' };
const region: Annotation = { ...base, annotationId: 'mark:0000000002:b', kind: 'stroke', points: [{ x: .5, y: .2 }, { x: .9, y: .2 }, { x: .9, y: .6 }, { x: .5, y: .6 }, { x: .5, y: .2 }], width: .01, text: '柱子加粗' };
const style = (html: string, className: string): string => new RegExp(`class="${className}[^"]*"[^>]*style="([^"]*)"`).exec(html)?.[1] ?? '';

test('a rotated 2:1 page is drawn in a box of the turned shape with the image turned inside it, not clipped', () => {
  const html = render(h(AnnotatedPreview, { src: '/p.png', alt: '立面', rotation: 90, marks: [point, region], initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  assert.match(style(html, 'annotation-box'), /left:150px;top:0;width:100px;height:200px/);
  // The unturned image is 200×100 and turns 90° inside the 100×200 box.
  assert.match(html, /<img[^>]*style="width:200px;height:100px;transform:translate\(-50%, -50%\) rotate\(90deg\)/);
});

test('numbered pins and outlines sit where the display transform puts them, and carry their text', () => {
  const html = render(h(AnnotatedPreview, { src: '/p.png', alt: '立面', rotation: 90, marks: [point, region], initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  // Point (.25,.5) turned 90° → (.5,.25); region top-left after turning → (.4,.5).
  assert.match(html, /class="annotation-pin is-point[^"]*" style="left:50%;top:25%[^"]*"[^>]*aria-label="标注 1：窗洞改成落地窗"[^>]*>1</);
  assert.match(html, /class="annotation-pin is-region[^"]*" style="left:40%;top:50%[^"]*"[^>]*aria-label="标注 2：柱子加粗"[^>]*>2</);
  assert.match(html, /<polyline points="0.8,0.5 0.8,0.9 0.4,0.9 0.4,0.5 0.8,0.5"/);
  assert.match(html, /aria-label="2 处标注"/);
});

test('an unrotated page in a wider frame is letterboxed and its marks follow the letterbox', () => {
  const html = render(h(AnnotatedPreview, { src: '/p.png', alt: 'p', rotation: 0, marks: [point], initialFrame: { width: 300, height: 300 }, initialImage: { width: 400, height: 200 } }));
  assert.match(style(html, 'annotation-box'), /left:0;top:75px;width:300px;height:150px/);
  assert.match(html, /left:25%;top:50%/);
});

test('the page pill names other pages that carry marks', () => {
  const html = render(h(AnnotatedPreview, { src: '/p.png', alt: 'p', rotation: 0, page: { current: 1, count: 5 }, markedPages: [3], initialFrame: { width: 300, height: 300 }, initialImage: { width: 400, height: 200 } }));
  assert.match(html, /1 \/ 5/); assert.match(html, /标注在第 3 页/);
  assert.doesNotMatch(render(h(AnnotatedPreview, { src: '/p.png', alt: 'p', rotation: 0, marks: [], initialFrame: { width: 300, height: 300 }, initialImage: { width: 400, height: 200 } })), /annotation-layer/, 'no marks, no layer');
});

test('the mark list numbers marks in order with edit and delete, and the badge shows the count', () => {
  const html = render(h(MarkList, { marks: [point, region], edit: async () => undefined, remove: async () => undefined }));
  assert.match(html, /data-mark="1"[\s\S]*窗洞改成落地窗[\s\S]*data-mark="2"[\s\S]*柱子加粗/);
  assert.match(html, /aria-label="删除标注 2"/); assert.equal(html.match(/>编辑</g)?.length, 2);
  assert.match(render(h(MarkCountBadge, { marks: [point, region] })), />标注 2</);
  assert.equal(render(h(MarkCountBadge, { marks: [] })), '');
});

test('in the text prompt Enter saves, Shift+Enter breaks the line, Escape cancels and composition is left alone', () => {
  assert.equal(markPromptKey('Enter', false, false), 'save');
  assert.equal(markPromptKey('Enter', true, false), undefined);
  assert.equal(markPromptKey('Escape', false, false), 'cancel');
  assert.equal(markPromptKey('Enter', false, true), undefined);
  assert.equal(markPromptKey('a', false, false), undefined);
});

/** The repository has no DOM: a narrow hook driver (as in canvas-option-cleanup.test.ts) keeps state between renders; effects never run. */
function hooks(render: () => React.ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0;
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect() { cursor++; }, useLayoutEffect() { cursor++; },
  };
  return { render() { cursor = 0; const previous = internals.H; try { internals.H = dispatcher; return render(); } finally { internals.H = previous; } } };
}
type Element = React.ReactElement<any>;
const find = (tree: React.ReactNode, predicate: (node: Element) => boolean): Element[] =>
  Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child as Element) ? [child as Element] : []), ...find((child.props as any).children, predicate)]);
const prompts = (tree: React.ReactNode) => find(tree, node => node.type === MarkTextPrompt);
const frameOf = (tree: React.ReactNode): Element => (tree as Element);
const pointer = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, stopPropagation() {}, currentTarget: { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }), querySelector: () => null } });
const page = (pageId: string): MarkTarget => ({ artifactRef: { artifactId: 'plan', version: 3 }, pageId });

test('a drawn mark is bound to the page shown at pointer-down: paging drops it, and a save carries that exact page', async () => {
  let target = page('page-1'), src = '/p1.png';
  const saved: PendingMark[] = [];
  const view = hooks(() => AnnotatedPreview({ src, alt: 'PDF', rotation: 0, marking: true, target, onMark: async mark => { saved.push(mark); }, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  frameOf(tree).props.onPointerDown(pointer(100, 50)); frameOf(tree).props.onPointerUp(pointer(300, 150));
  tree = view.render();
  assert.equal(prompts(tree).length, 1, 'the prompt opens for the region');
  // The card pages to page 2 before the text is saved: the unsaved mark no longer shows and cannot be saved there.
  target = page('page-2'); src = '/p2.png'; tree = view.render();
  assert.equal(prompts(tree).length, 0);
  assert.equal(find(tree, node => /annotation-box/.test(node.props.className ?? ''))[0]!.props.style.inset, 0, 'the new page is measured again before marks are drawn on it');
  // A drag that began on page 1 and ends on page 2 is not a mark either.
  target = page('page-1'); src = '/p1.png'; tree = view.render();
  frameOf(tree).props.onPointerDown(pointer(100, 50)); target = page('page-2'); tree = view.render(); frameOf(tree).props.onPointerUp(pointer(300, 150));
  assert.equal(prompts(view.render()).length, 0);
  // Marked on page 2 and saved: the save names page 2 and keeps one creation identity across attempts.
  tree = view.render(); frameOf(tree).props.onPointerDown(pointer(200, 100)); frameOf(tree).props.onPointerUp(pointer(200, 100));
  const prompt = prompts(view.render())[0]!;
  await prompt.props.onSave('改这里'); await prompt.props.onSave('改这里');
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[0]!.creation!.target, page('page-2'));
  assert.equal(saved[0]!.creation!.annotationId, saved[1]!.creation!.annotationId);
  assert.match(saved[0]!.creation!.annotationId, /^mark:[0-9a-z]{10}:/);
});

test('from the keyboard, arrow keys move a mark cursor in the displayed direction and Enter marks it', () => {
  const view = hooks(() => AnnotatedPreview({ src: '/p.png', alt: '立面', rotation: 90, marking: true, target: page('page-1'), onMark: async () => undefined, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  assert.equal(frameOf(tree).props.tabIndex, 0); assert.match(frameOf(tree).props['aria-label'], /方向键/);
  const key = (name: string, shiftKey = false) => { const self = {}; frameOf(tree).props.onKeyDown({ key: name, shiftKey, target: self, currentTarget: self, preventDefault() {}, stopPropagation() {} }); tree = view.render(); };
  key('ArrowRight', true); key('Enter');
  const [prompt] = prompts(tree); assert.ok(prompt, 'Enter opens the text prompt');
  // On a 90° card the shown top-left is the source bottom-left, so shown-right is source-up.
  assert.deepEqual(moveMarkCursor({ x: .5, y: .5 }, 'ArrowRight', true, 90), { x: .5, y: .4 });
  assert.deepEqual(moveMarkCursor({ x: 0, y: 0 }, 'ArrowLeft', false, 0), { x: 0, y: 0 }, 'kept on the page');
  assert.equal(moveMarkCursor({ x: .5, y: .5 }, 'a', false, 0), undefined);
});

test('the text prompt keeps Tab inside, Escape anywhere cancels, and a saved-but-not-input mark only retries the input', async () => {
  assert.equal(trappedFocus(['text', 'cancel', 'save'], 'save', false), 'text');
  assert.equal(trappedFocus(['text', 'cancel', 'save'], 'text', true), 'save');
  assert.equal(trappedFocus(['text', 'cancel', 'save'], 'cancel', false), 'save', 'every Tab is moved by the prompt, so focusing never scrolls the canvas');
  assert.equal(trappedFocus(['text', 'cancel', 'save'], 'cancel', true), 'text');
  assert.equal(trappedFocus(['text', 'cancel', 'save'], 'outside', false), 'text');
  let cancelled = 0, attempts = 0;
  const view = hooks(() => MarkTextPrompt({ initial: '改这里', onCancel: () => { cancelled++; }, onSave: async () => { attempts++; throw Object.assign(new Error('标注已保存，但卡片未能作为输入：网络中断'), { saved: true }); } }));
  let tree = view.render();
  (tree as Element).props.onKeyDown({ key: 'Escape', nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} });
  assert.equal(cancelled, 1, 'Escape on the buttons cancels too');
  find(tree, node => node.props.className === 'card-mini-btn is-primary')[0]!.props.onClick();
  await new Promise(resolve => setImmediate(resolve)); tree = view.render();
  assert.equal(attempts, 1);
  assert.equal(find(tree, node => node.type === 'textarea')[0]!.props.readOnly, true, 'the saved text cannot change on retry');
  assert.match(renderToStaticMarkup(tree as ReactElement), /重试作为输入[\s\S]*标注已保存，但卡片未能作为输入/);
});

test('editing a mark saves against the snapshot taken when editing began, not a newer board value', async () => {
  const edits: Array<{ mark: Annotation; text: string }> = [];
  let marks: Annotation[] = [point, region];
  const view = hooks(() => MarkList({ marks, edit: async (mark, text) => { edits.push({ mark, text }); } }));
  let tree = view.render();
  find(tree, node => node.props['data-mark-edit'] === point.annotationId)[0]!.props.onClick();
  // Another editor changes mark 1 while the prompt is open; the refresh must not become the expected value.
  marks = [{ ...point, text: '对方的修改' } as Annotation, region]; tree = view.render();
  const prompt = prompts(tree)[0]!;
  assert.equal(prompt.props.initial, '窗洞改成落地窗');
  await prompt.props.onSave('我的修改');
  assert.equal(edits[0]!.mark.text, '窗洞改成落地窗');
  // A mark deleted meanwhile says so instead of silently closing the editor.
  find(view.render(), node => node.props['data-mark-edit'] === region.annotationId)[0]!.props.onClick();
  marks = [point]; assert.match(text(view.render()), /标注 2 已被其他编辑删除/);
});
const text = (tree: React.ReactNode): string => Children.toArray(tree).map(child => isValidElement(child) ? text((child.props as any).children) : String(child)).join('');

/** A minimal element for the window key listeners: it matches the selectors it was given and has a parent. */
class FakeElement {
  constructor(readonly selectors: string[], readonly parent?: FakeElement) {}
  matches(selector: string): boolean { return selector.split(',').some(part => this.selectors.includes(part.trim())); }
  closest(selector: string): FakeElement | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
}
function domGlobals(t: import('node:test').TestContext, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
}
/** A pointer over a preview whose image reports its natural size (a newly shown source is not measured yet). */
const measuredPointer = (x: number, y: number) => ({ ...pointer(x, y), currentTarget: { ...pointer(x, y).currentTarget, querySelector: () => ({ naturalWidth: 800, naturalHeight: 400 }) } });
const keyEvent = (key: string, target: unknown, shiftKey = false) => ({ key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, shiftKey, target, currentTarget: target, defaultPrevented: false, isComposing: false, keyCode: 0, stopped: false, nativeEvent: { isComposing: false },
  preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } });

test('in mark mode the focused preview keeps arrows, Shift+arrows and Enter; tool letters and Escape still reach the canvas', async t => {
  domGlobals(t, { Element: FakeElement, document: { querySelector: () => null, activeElement: null } });
  const { takeCardArrows, handleCanvasKey, MARK_KEYBOARD_ATTRIBUTE } = await import('../src/design-canvas/keyboard-shortcuts.js');
  const nudges: number[][] = [], tools: string[] = []; let deselected = 0;
  const state = { hasSelection: true, toolActive: true, handlers: { nudge: (dx: number, dy: number) => { nudges.push([dx, dy]); }, tool: (tool: string) => { tools.push(tool); }, deselect: () => { deselected++; } } };
  const flow = { zoomIn: async () => true, zoomOut: async () => true, zoomTo: async () => true, fitView: async () => true, getViewport: () => ({ x: 0, y: 0, zoom: 1 }) };
  const view = hooks(() => AnnotatedPreview({ src: '/p.png', alt: '立面', rotation: 0, marking: true, target: page('page-1'), onMark: async () => undefined, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  assert.equal(frameOf(tree).props[MARK_KEYBOARD_ATTRIBUTE], '', 'the marking preview is marked as owning its keys');
  const card = new FakeElement(['.react-flow__node']), frame = new FakeElement([`[${MARK_KEYBOARD_ATTRIBUTE}]`, '.design-preview-frame'], card), button = new FakeElement(['.card-mini-btn'], card);
  /** The browser's order: window capture, then React's handlers (whose stopPropagation also stops the native event), then window bubble. */
  const press = (key: string, target: FakeElement, shiftKey = false) => {
    const event = keyEvent(key, target, shiftKey);
    takeCardArrows(event as unknown as KeyboardEvent, state as never);
    if (!event.stopped && target === frame) { frameOf(tree).props.onKeyDown(event); tree = view.render(); }
    if (!event.stopped) handleCanvasKey(event as unknown as KeyboardEvent, state as never, flow as never);
    return event;
  };
  const cursor = () => find(tree, node => /is-cursor/.test(node.props.className ?? ''))[0]?.props.style;
  assert.ok(press('ArrowRight', frame).defaultPrevented);
  assert.deepEqual(nudges, [], 'the card is not nudged'); assert.deepEqual(cursor(), { left: '52%', top: '50%' });
  press('ArrowDown', frame, true);
  assert.deepEqual(nudges, []); assert.deepEqual(cursor(), { left: '52%', top: '60%' }, 'Shift+arrow is the large cursor step');
  press('v', frame); assert.deepEqual(tools, ['select'], 'tool letters still switch tools');
  press('Escape', frame); assert.equal(deselected, 1, 'Escape still leaves the tool');
  press('Enter', frame); assert.equal(prompts(tree).length, 1, 'Enter marks the cursor');
  // Anything else in the card still turns arrows into the saved, undoable nudge.
  assert.ok(press('ArrowLeft', button).stopped); assert.deepEqual(nudges, [[-10, 0]]);
});

test('a save that completes late closes only its own prompt: not a newer one on another page or in a new mark session', async () => {
  let target = page('page-1'), src = '/p1.png', marking = true, ended = 0;
  const finish: Array<() => void> = [];
  const view = hooks(() => AnnotatedPreview({ src, alt: 'PDF', rotation: 0, marking, target, onMark: () => new Promise<void>(resolve => finish.push(resolve)), endMarking: () => { ended++; }, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  const mark = (x: number) => { frameOf(tree).props.onPointerDown(measuredPointer(x, 50)); frameOf(tree).props.onPointerUp(measuredPointer(x, 50)); tree = view.render(); };
  mark(100);
  const first = prompts(tree)[0]!.props.onSave('第一页'); // saving…
  target = page('page-2'); src = '/p2.png'; tree = view.render();
  mark(300);
  const second = prompts(tree)[0]!;
  assert.equal(second.props.label, '标注内容');
  finish[0]!(); await first; tree = view.render();
  assert.equal(prompts(tree).length, 1, 'the page-2 prompt and its text stay open');
  assert.equal(prompts(tree)[0]!.key, second.key); assert.equal(ended, 0, 'mark mode is not left under the newer prompt');
  const done = second.props.onSave('第二页'); finish[1]!(); await done; tree = view.render();
  assert.equal(prompts(tree).length, 0); assert.equal(ended, 1, 'its own save closes it');
  // Leaving and re-entering mark mode starts a new session; a save from the old session does not end the new one.
  mark(100); const old = prompts(tree)[0]!.props.onSave('旧的');
  marking = false; tree = view.render(); marking = true; tree = view.render();
  finish[2]!(); await old;
  assert.equal(ended, 1);
});

test('a change of the preview source alone drops a drag in progress and an open prompt; new marks keep the shown page', () => {
  let src = '/p1.png';
  const saved: PendingMark[] = [];
  const at = measuredPointer;
  const view = hooks(() => AnnotatedPreview({ src, alt: 'p', rotation: 0, marking: true, target: page('page-1'), onMark: async mark => { saved.push(mark); }, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  frameOf(tree).props.onPointerDown(at(100, 50));
  src = '/p1-sharper.png'; tree = view.render();
  frameOf(tree).props.onPointerUp(at(300, 150)); tree = view.render();
  assert.equal(prompts(tree).length, 0, 'a drag across a source change is not a mark');
  frameOf(tree).props.onPointerDown(at(100, 50)); frameOf(tree).props.onPointerUp(at(300, 150)); tree = view.render();
  const prompt = prompts(tree)[0]!;
  assert.ok(prompt, 'on the new source a drag marks again');
  src = '/p1.png'; tree = view.render();
  assert.equal(prompts(tree).length, 0, 'the open prompt is dropped with the source it was drawn on');
  void prompt.props.onSave('x');
  assert.deepEqual(saved[0]!.creation!.target, page('page-1'), 'the persisted target is the shown page, not the source URL');
});

test('while saving, focus stays inside the prompt: the text is read-only (not disabled) and Tab never leaves', async t => {
  const focused: Array<[string, unknown]> = [];
  const button = { tagName: 'BUTTON' }, textarea = { tagName: 'TEXTAREA', disabled: false, focus: (options: unknown) => focused.push(['textarea', options]) };
  domGlobals(t, { document: { activeElement: button } });
  const view = hooks(() => MarkTextPrompt({ initial: '改这里', onCancel: () => undefined, onSave: () => new Promise<void>(() => undefined) }));
  let tree = view.render() as Element;
  assert.equal(tree.props.tabIndex, -1, 'the dialog itself can hold focus');
  tree.props.ref.current = { contains: (element: unknown) => element === button, focus: (options: unknown) => focused.push(['dialog', options]) };
  find(tree, node => node.type === 'textarea')[0]!.props.ref.current = textarea;
  // Clicking 保存 disables the button that has focus: focus moves to the text first, without scrolling.
  find(tree, node => node.props.className === 'card-mini-btn is-primary')[0]!.props.onClick();
  assert.deepEqual(focused, [['textarea', { preventScroll: true }]]);
  tree = view.render() as Element;
  const field = find(tree, node => node.type === 'textarea')[0]!;
  assert.equal(field.props.disabled, undefined); assert.equal(field.props.readOnly, true); assert.equal(tree.props['aria-busy'], true);
  const tab = (controls: unknown[]) => { let prevented = false; tree.props.onKeyDown({ key: 'Tab', shiftKey: false, nativeEvent: { isComposing: false }, stopPropagation() {}, preventDefault() { prevented = true; },
    currentTarget: { querySelectorAll: () => controls, focus: (options: unknown) => focused.push(['dialog', options]) } }); return prevented; };
  (globalThis as { document: { activeElement: unknown } }).document.activeElement = textarea;
  assert.ok(tab([textarea, { disabled: true }, { disabled: true }]), 'Tab from the only enabled control wraps to it');
  assert.deepEqual(focused.at(-1), ['textarea', { preventScroll: true }]);
  assert.ok(tab([{ disabled: true }]), 'with nothing enabled Tab is still kept in');
  assert.deepEqual(focused.at(-1), ['dialog', { preventScroll: true }]);
});

test('shapes span the drag: a rectangle is a closed box, an ellipse a closed ring inside it, an arrow a shaft with two barbs at the tip', () => {
  const rect = shapePoints('rect', { x: .6, y: .5 }, { x: .2, y: .1 });
  assert.deepEqual(rect, [{ x: .2, y: .1 }, { x: .6, y: .1 }, { x: .6, y: .5 }, { x: .2, y: .5 }, { x: .2, y: .1 }]);
  const ring = shapePoints('ellipse', { x: .2, y: .1 }, { x: .6, y: .5 });
  assert.deepEqual(ring[0], ring.at(-1)); assert.deepEqual(outlineBounds(ring), { first: { x: .2, y: .1 }, second: { x: .6, y: .5 } });
  const arrow = shapePoints('arrow', { x: .1, y: .5 }, { x: .5, y: .5 }, 2);
  assert.equal(arrow.length, 5); assert.deepEqual(arrow[1], { x: .5, y: .5 }); assert.deepEqual(arrow[3], { x: .5, y: .5 });
  assert.ok(arrow[2]!.x < .5 && arrow[4]!.x < .5 && arrow[2]!.y + arrow[4]!.y === 1, 'barbs point back, mirrored about the shaft');
  assert.ok(shapePoints('ellipse', { x: -.5, y: .5 }, { x: .5, y: 1.5 }).every(point => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1), 'kept on the page');
});

test('a freehand line drops near-duplicate points, keeps its end, and never exceeds the contract limit', () => {
  assert.deepEqual(thinStroke([{ x: .1, y: .1 }, { x: .1001, y: .1 }, { x: .2, y: .2 }, { x: .2005, y: .2 }]), [{ x: .1, y: .1 }, { x: .2, y: .2 }, { x: .2005, y: .2 }]);
  const long = Array.from({ length: 10000 }, (_, index) => ({ x: index / 10000, y: (index % 2) / 2 }));
  const thinned = thinStroke(long);
  assert.equal(thinned.length, MARK_POINTS_LIMIT); assert.deepEqual(thinned[0], long[0]); assert.deepEqual(thinned.at(-1), { x: .9999, y: .5 });
});

test('a local draft keeps a drawn line or shape as its bounding box', () => {
  assert.deepEqual(markExtent({ kind: 'stroke', points: [{ x: .4, y: .2 }, { x: .1, y: .6 }, { x: .3, y: .3 }] }), { point: { x: .1, y: .2 }, end: { x: .4, y: .6 } });
  assert.deepEqual(markExtent({ kind: 'point', point: { x: .3, y: .3 } }), { point: { x: .3, y: .3 } });
});

test('the pen draws live as the pointer moves and saves the line it drew; a shape tool saves its outline; a click still marks a point', () => {
  for (const [tool, kind] of [['pen', 'stroke'], ['ellipse', 'stroke'], ['arrow', 'stroke'], ['rect', 'region'], ['pin', 'region']] as const) {
    const view = hooks(() => AnnotatedPreview({ src: '/p.png', alt: 'p', rotation: 0, marking: true, tool, target: page('page-1'), onMark: async () => undefined, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
    let tree = view.render();
    frameOf(tree).props.onPointerDown(measuredPointer(100, 50));
    frameOf(tree).props.onPointerMove(measuredPointer(200, 100)); tree = view.render();
    assert.equal(find(tree, node => node.props.className === 'annotation-outlines is-pending').length, 1, `${tool}: the outline is drawn while dragging`);
    frameOf(tree).props.onPointerMove(measuredPointer(300, 150)); frameOf(tree).props.onPointerUp(measuredPointer(300, 150)); tree = view.render();
    const prompt = prompts(tree)[0]!;
    assert.equal(prompt.props.label, '区域标注内容', `${tool}: a drag opens the region prompt`);
  }
  let saved: PendingMark | undefined;
  const view = hooks(() => AnnotatedPreview({ src: '/p.png', alt: 'p', rotation: 0, marking: true, tool: 'pen', target: page('page-1'), onMark: async value => { saved = value; }, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  frameOf(tree).props.onPointerDown(measuredPointer(100, 50));
  for (const x of [150, 200, 250]) frameOf(tree).props.onPointerMove(measuredPointer(x, x / 2));
  frameOf(tree).props.onPointerUp(measuredPointer(300, 150)); tree = view.render();
  void prompts(tree)[0]!.props.onSave('沿这条线开窗');
  assert.equal(saved?.kind, 'stroke');
  if (saved?.kind === 'stroke') assert.deepEqual(saved.points, [{ x: .25, y: .25 }, { x: .375, y: .375 }, { x: .5, y: .5 }, { x: .625, y: .625 }, { x: .75, y: .75 }]);
  const click = hooks(() => AnnotatedPreview({ src: '/p.png', alt: 'p', rotation: 0, marking: true, tool: 'ellipse', target: page('page-1'), onMark: async () => undefined, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let other = click.render();
  frameOf(other).props.onPointerDown(measuredPointer(100, 50)); frameOf(other).props.onPointerUp(measuredPointer(100, 50)); other = click.render();
  assert.equal(prompts(other)[0]!.props.label, '标注内容', 'a click with a shape tool marks a point');
});

test('with handlers, a click on a line or a pin opens that mark\'s actions; lines are not hit while a drawing tool owns the picture', () => {
  const removed: string[] = [];
  const handlers = { edit: async () => undefined, remove: async (mark: Annotation) => { removed.push(mark.annotationId); } };
  const layer = hooks(() => AnnotationLayer({ marks: [point, region], rotation: 0, ...handlers, hitLines: true }));
  let tree = layer.render();
  const hit = find(tree, node => node.props.className === 'annotation-hit nodrag nopan');
  assert.equal(hit.length, 1, 'only the line mark gets a hit outline');
  let stopped = false;
  hit[0]!.props.onClick({ stopPropagation() { stopped = true; } }); tree = layer.render();
  assert.ok(stopped, 'the click does not reach the card');
  const open = find(tree, node => node.props.open === true);
  assert.equal(open.length, 1);
  assert.equal(find(tree, node => node.type === MarkActions)[0]!.props.mark.annotationId, region.annotationId, 'the line opens its own mark');
  assert.equal(find(tree, node => node.type === MarkActions)[0]!.props.number, 2);
  open[0]!.props.onOpenChange(false); tree = layer.render();
  assert.equal(find(tree, node => node.type === MarkActions).length, 0, 'closing hides the actions');
  find(tree, node => typeof node.props.onOpenChange === 'function')[0]!.props.onOpenChange(true); tree = layer.render();
  assert.equal(find(tree, node => node.type === MarkActions)[0]!.props.mark.annotationId, point.annotationId, 'a pin opens its mark');

  const drawing = hooks(() => AnnotationLayer({ marks: [region], rotation: 0, ...handlers, hitLines: false })).render();
  assert.equal(find(drawing, node => node.props.className === 'annotation-hit nodrag nopan').length, 0, 'drawing over a line never opens it');
  const readOnly = render(h(AnnotationLayer, { marks: [point, region], rotation: 0, hitLines: true }));
  assert.doesNotMatch(readOnly, /annotation-hit|aria-haspopup/, 'without handlers the marks only show their text');
});

test('the mark actions show the note, delete with the button or Delete/Backspace, and keep the mark on a failed delete', async () => {
  let closed = 0; const removed: Annotation[] = [];
  let fail = true;
  const view = hooks(() => MarkActions({ mark: region, number: 2, edit: async () => undefined, remove: async mark => { removed.push(mark); if (fail) throw new Error('网络中断'); }, close: () => { closed++; } }));
  let tree = view.render() as Element;
  assert.match(renderToStaticMarkup(tree), /标注 2[\s\S]*柱子加粗[\s\S]*编辑备注[\s\S]*删除/);
  const press = (key: string, tagName = 'DIV') => { let prevented = false; tree.props.onKeyDown({ key, target: { tagName }, preventDefault() { prevented = true; }, stopPropagation() {} }); return prevented; };
  assert.equal(press('Delete', 'TEXTAREA'), false, 'typing in a note never deletes');
  assert.equal(press('a'), false);
  assert.equal(press('Delete'), true);
  await new Promise(resolve => setImmediate(resolve)); tree = view.render() as Element;
  assert.equal(removed.length, 1); assert.equal(closed, 0, 'a failed delete keeps the actions open');
  assert.match(renderToStaticMarkup(tree), /网络中断/);
  fail = false;
  find(tree, node => node.props.className === 'card-mini-btn is-destructive')[0]!.props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(removed.length, 2); assert.equal(closed, 1, 'a delete closes the actions');
  assert.equal(deletesMark('Backspace', false), true); assert.equal(deletesMark('Backspace', true), false);
  const empty = renderToStaticMarkup(hooks(() => MarkActions({ mark: { ...region, text: undefined } as Annotation, number: 1, edit: async () => undefined, close() {} })).render() as Element);
  assert.match(empty, /（无备注）[\s\S]*添加备注/); assert.doesNotMatch(empty, />删除</, 'no delete without a handler');
});

test('editing a note from the actions saves through the edit handler and closes', async () => {
  let closed = 0; const edits: string[] = [], snapshots: Annotation[] = [];
  let shown: Annotation = region;
  const view = hooks(() => MarkActions({ mark: shown, number: 2, edit: async (mark, text) => { snapshots.push(mark); edits.push(text); }, close: () => { closed++; } }));
  let tree = view.render() as Element;
  find(tree, node => node.props.className === 'card-mini-btn' && node.props.children === '编辑备注')[0]!.props.onClick(); tree = view.render() as Element;
  // A board refresh while editing does not change what the save expects.
  shown = { ...region, text: '别人改过' } as Annotation; tree = view.render() as Element;
  const prompt = prompts(tree)[0]!;
  assert.equal(prompt.props.initial, '柱子加粗');
  await prompt.props.onSave('柱子加粗到 600');
  assert.deepEqual(edits, ['柱子加粗到 600']); assert.equal(closed, 1);
  assert.equal(snapshots[0]!.text, '柱子加粗', 'the save carries the snapshot taken when editing began');
});


test('human and agent marks share the layer with author colours, chips and stable numbers under filtering', () => {
  const agent = { ...region, annotationId: 'agent-mark', author: { kind: 'agent', runId: 'run', toolCallId: 'call' } };
  const marks = [point, agent];
  const both = render(h(AnnotationLayer, { marks, rotation: 90 }));
  assert.match(both, /data-author="agent"/); assert.match(both, /stroke:var\(--md-sys-color-tertiary\)/);
  assert.match(both, /--mark-color:var\(--md-sys-color-on-surface\)/); assert.match(both, /canvas-author-chip is-agent[^>]*>AI</);
  assert.match(both, /data-composition-role="notes"/);
  assert.match(both, /points="0.8,0.5 0.8,0.9 0.4,0.9 0.4,0.5 0.8,0.5"/);
  const original = structuredClone(marks);
  const agents = render(h(AnnotationLayer, { marks, rotation: 90, authors: { human: false, agent: true } }));
  assert.doesNotMatch(agents, /data-mark="1"/); assert.match(agents, /data-mark="2"/); assert.match(agents, /aria-label="1 处标注"/);
  const humans = render(h(AnnotationLayer, { marks, rotation: 0, authors: { human: true, agent: false } }));
  assert.match(humans, /data-mark="1"/); assert.doesNotMatch(humans, /data-mark="2"|is-agent/);
  assert.equal(render(h(AnnotationLayer, { marks, rotation: 0, authors: { human: false, agent: false } })), '');
  assert.deepEqual(marks, original, 'filters never rewrite author, colour, numbering or geometry');
});

test('author checkboxes change the shared preview visibility without removing any annotation', () => {
  let authors = { human: true, agent: true };
  const view = hooks(() => MarkAuthorFilters({ authors, onChange: value => { authors = value; } }));
  let tree = view.render(); const fields = find(tree, node => node.type === 'input');
  fields[1]!.props.onChange({ target: { checked: false } }); assert.deepEqual(authors, { human: true, agent: false });
  tree = view.render(); find(tree, node => node.type === 'input')[0]!.props.onChange({ target: { checked: false } });
  assert.deepEqual(authors, { human: false, agent: false });
  const html = render(h(AnnotatedPreview, { src: '/p.png', alt: 'p', rotation: 0, marks: [point, { ...region, author: { kind: 'agent' } } as Annotation], authors,
    onAuthorsChange: value => { authors = value; }, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  assert.doesNotMatch(html, /class="annotation-layer"/); assert.match(html, /AI 标注/); assert.match(html, /人的标注/);
});

test('the same context menu keeps, deletes or prefills either author’s mark; right click stays on the annotation', async () => {
  const agent = { ...region, author: { kind: 'agent' } }, calls: string[] = [];
  for (const mark of [region, agent]) {
    const layer = hooks(() => AnnotationLayer({ marks: [mark], rotation: 0, remove: async value => { calls.push(`remove:${value.annotationId}`); }, interject: async value => { calls.push(`interject:${value.text}`); }, hitLines: true }));
    let tree = layer.render(); let stopped = false, prevented = false;
    find(tree, node => node.props['data-mark'] === 1)[0]!.props.onContextMenu({ preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    tree = layer.render(); assert.ok(stopped && prevented); assert.equal(find(tree, node => node.type === MarkActions).length, 1);
    let closed = 0;
    const actions = hooks(() => MarkActions({ mark, number: 1, remove: async value => { calls.push(`remove:${value.annotationId}`); }, interject: async value => { calls.push(`interject:${value.text}`); }, close: () => { closed++; } }));
    const keep = find(actions.render(), node => node.type === 'button' && node.props.children === '保留')[0]!;
    const before = calls.length; keep.props.onClick(); assert.equal(closed, 1); assert.equal(calls.length, before, 'keep retains the existing board record');
    find(actions.render(), node => node.type === 'button' && node.props.children === '变成插话')[0]!.props.onClick();
    await new Promise(resolve => setImmediate(resolve)); assert.equal(calls.at(-1), 'interject:柱子加粗'); assert.equal(closed, 2);
  }
});


test('HTML and SVG bodies reuse the same author-aware annotation layer', () => {
  const html = render(h(AnnotatedContent, { content: h('iframe', { title: 'Static result' }), marks: [point, region], authors: { human: false, agent: true }, authorOf: mark => mark.annotationId === region.annotationId ? 'agent' : 'human' }));
  assert.match(html, /<iframe title="Static result"/); assert.match(html, /data-mark="2"/); assert.doesNotMatch(html, /data-mark="1"/);
  assert.match(html, /stroke:var\(--md-sys-color-tertiary\)/); assert.match(html, /canvas-author-chip is-agent/);
});

test('a body card in pen or mark mode gets the drawing surface over its measured box; with no tool it has none', () => {
  const pen = { tool: 'pen' as const, style: { color: '#c8372d', width: .04 } }; // color-literal-ok: test data
  const idle = render(h(AnnotatedContent, { content: h('iframe', { title: 'Static result' }), marks: [] }));
  assert.doesNotMatch(idle, /draw-surface/);
  const drawing = render(h(AnnotatedContent, { content: h('iframe', { title: 'Static result' }), marks: [], title: 'SVG', drawing: pen, onStroke: async () => {} }));
  assert.match(drawing, /class="annotation-content-draw"[^>]*><div class="draw-surface[^"]*is-drawing"/);
  const marking = render(h(AnnotatedContent, { content: h('div', {}, 'text'), marks: [point], marking: true, onMark: async () => {}, target: { artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-1' } }));
  assert.match(marking, /draw-surface[^"]*is-marking/);
});

test('object outlines share the preview layer, toggle, highlight and preserve pending exclusions', async () => {
  const { readFileSync } = await import('node:fs');
  const { ObjectChip, ObjectOutlines } = await import('../src/design-canvas/object-marks.js');
  const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8'));
  const saved: PendingMark[] = [];
  const marked = { ...point, objectRefs: [record.selection.objects[0]] };
  const view = hooks(() => AnnotatedPreview({ src: '/p.png', alt: 'Capture', rotation: 0, marking: true, marks: [marked], target: page('page-1'), objectActions: { record }, onMark: async mark => { saved.push(mark); }, initialFrame: { width: 400, height: 200 }, initialImage: { width: 800, height: 400 } }));
  let tree = view.render();
  const outline = () => find(view.render(), node => node.type === ObjectOutlines)[0]!;
  assert.equal(outline().props.visible, true);
  find(tree, node => node.type === AnnotationLayer)[0]!.props.hover(marked);
  assert.equal(outline().props.resolved[0].id, record.selection.objects[0].id);
  find(tree, node => node.type === 'input')[0]!.props.onChange({ target: { checked: false } });
  assert.equal(outline().props.visible, false);
  frameOf(tree).props.onPointerDown(pointer(36, 38)); frameOf(tree).props.onPointerUp(pointer(204, 162));
  tree = view.render(); const prompt = prompts(tree)[0]!;
  const chip = find(prompt.props.children, node => node.type === ObjectChip)[0]!;
  assert.equal(chip.props.objects.length, 2); chip.props.onRemove(record.selection.objects[0].id);
  await prompts(view.render())[0]!.props.onSave('Only the second');
  assert.deepEqual(saved[0]!.objectRefs?.map(object => object.id), [record.selection.objects[1].id]);
});
