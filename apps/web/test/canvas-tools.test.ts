// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea } from '@aimo/contracts/web';
import { availableTools, canvasTools, effectiveTool, flowGesture, isDrawingTool, isLastingTool, storedTool, storeTool, toolForKey, toolStorageKey } from '../src/design-canvas/canvas-tools.js';
import { resolveCanvasShortcut } from '../src/design-canvas/keyboard-shortcuts.js';
import { getShortcutCategories } from '../src/design-canvas/shortcuts-modal.js';
import { isNoteArtifact, NOTE_MEDIA_TYPE, noteName, normalizeNote, placeNoteVersion } from '../src/design-canvas/canvas-note.js';

const memory = () => { const values = new Map<string, string>(); return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }; };

test('tool letters use the physical key, never with a modifier, and do not collide with existing shortcuts', () => {
  assert.deepEqual(canvasTools.map(tool => [tool.tool, tool.key]), [['select', 'V'], ['pen', 'P'], ['shape', 'R'], ['note', 'N']]);
  assert.deepEqual(resolveCanvasShortcut({ key: 'v', code: 'KeyV' }, false), { kind: 'tool', tool: 'select' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'з', code: 'KeyP' }, false), { kind: 'tool', tool: 'pen' }, 'a non-Latin layout still reaches the tool');
  assert.deepEqual(resolveCanvasShortcut({ key: 'r', code: 'KeyR' }, true), { kind: 'tool', tool: 'shape' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'n', code: 'KeyN' }, false), { kind: 'tool', tool: 'note' });
  // Modified letters keep their existing meanings.
  assert.deepEqual(resolveCanvasShortcut({ key: 'v', code: 'KeyV', metaKey: true }, false), { kind: 'paste' });
  assert.deepEqual(resolveCanvasShortcut({ key: '√', code: 'KeyV', altKey: true }, true), { kind: 'compare' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'P', code: 'KeyP', shiftKey: true }, true), { kind: 'preview' }, 'Shift+P stays 预览');
  assert.equal(resolveCanvasShortcut({ key: 'r', code: 'KeyR', ctrlKey: true }, false), undefined, 'browser reload is never taken as 图形');
  assert.deepEqual(resolveCanvasShortcut({ key: 'x', code: 'KeyX' }, false), { kind: 'connections' });
  assert.equal(toolForKey('q'), undefined);
});

test('Escape leaves a tool even without a selection, and still deselects', () => {
  assert.equal(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, false), undefined, 'nothing to cancel');
  assert.deepEqual(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, false, true), { kind: 'deselect' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'Escape', code: 'Escape' }, true, false), { kind: 'deselect' });
});

test('workflow layers offer only the tools that act on their nodes', () => {
  assert.deepEqual(availableTools(false).map(tool => tool.tool), ['select', 'pen', 'shape', 'note']);
  assert.deepEqual(availableTools(true).map(tool => tool.tool), ['select']);
  for (const tool of ['pen', 'shape', 'note'] as const) { assert.equal(effectiveTool(tool, true), 'select'); assert.equal(effectiveTool(tool, false), tool); }
  assert.equal(isDrawingTool('pen'), true); assert.equal(isDrawingTool('shape'), true); assert.equal(isDrawingTool('select'), false);
});

test('in every tool a drag on empty canvas selects; the other buttons, space-drag and the trackpad pan', () => {
  assert.deepEqual(flowGesture('select'), { selectionOnDrag: true, panOnDrag: [1, 2], panOnScroll: true, zoomOnPinch: true, zoomOnDoubleClick: false });
  assert.equal(flowGesture('pen').selectionOnDrag, false, '画笔 draws on empty canvas; Shift+drag selects'); assert.equal(flowGesture('shape').selectionOnDrag, false); assert.equal(flowGesture('note').selectionOnDrag, true);
});

test('the lasting tool is remembered per user; one-shot tools and bad values are not; earlier tools map to their successors', () => {
  const storage = memory();
  assert.equal(storedTool('user-a', storage), 'select', 'default is 选择');
  storeTool('user-a', 'pen', storage);
  assert.equal(storedTool('user-a', storage), 'pen');
  assert.equal(storedTool('user-b', storage), 'select', 'another user keeps their own choice');
  storeTool('user-a', 'note', storage);
  assert.equal(storedTool('user-a', storage), 'pen', 'one-shot tools are not remembered');
  assert.equal(isLastingTool('shape'), true); assert.equal(isLastingTool('note'), false);
  storage.values.set(toolStorageKey('user-a'), 'box'); assert.equal(storedTool('user-a', storage), 'select', '框选 is 选择 now');
  storage.values.set(toolStorageKey('user-a'), 'mark'); assert.equal(storedTool('user-a', storage), 'pen', '标注 is 画笔 now');
  storage.values.set(toolStorageKey('user-a'), 'sketch'); assert.equal(storedTool('user-a', storage), 'select');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(storedTool('user-a', broken), 'select'); assert.doesNotThrow(() => storeTool('user-a', 'pen', broken));
});

test('the shortcuts guide lists every tool with its key and Escape', () => {
  const tools = getShortcutCategories().find(category => category.title === '画布工具');
  assert.ok(tools);
  for (const tool of canvasTools) assert.ok(tools.items.some(item => item.keys.join() === tool.key && item.description.startsWith(tool.label)), tool.label);
  assert.ok(tools.items.some(item => item.keys.join() === 'Esc' && item.description.includes('选择')));
});

test('a note is a text artifact named by its first line, and an edit moves only its own card onto the new version', () => {
  assert.ok(NOTE_MEDIA_TYPE.startsWith('text/'), 'text artifacts are read as text wherever they are used');
  assert.equal(isNoteArtifact({ mediaType: NOTE_MEDIA_TYPE }), true); assert.equal(isNoteArtifact({ mediaType: 'text/markdown' }), false);
  assert.equal(noteName('# 立面方向\n改成竖向百叶'), '立面方向.md');
  assert.equal(noteName('\n\n  '), '便签.md');
  assert.equal(noteName('a/b\\c:d'), 'a b c d.md', 'a note name is a filename, never a path');
  assert.equal([...noteName('长'.repeat(40)).replace(/\.md$/, '')].length, 24);
  assert.equal(normalizeNote('一\r\n二\r三  \n\n'), '一\n二\n三');
  const card = (placementId: string, artifactId: string) => ({ placementId, resourceRef: { kind: 'artifact' as const, resourceId: artifactId, version: 1, pageId: 'page-1' }, position: { x: 10, y: 20 }, width: 260, height: 200, collapsed: false, locked: false });
  const area = { placements: [card('p1', 'note-1'), card('p2', 'note-1')] } as unknown as CanvasTaskArea;
  const next = placeNoteVersion(area, 'p1', { artifactId: 'note-2', version: 1 });
  assert.deepEqual(next.placements[0]!.resourceRef, { kind: 'artifact', resourceId: 'note-2', version: 1, pageId: 'page-1' });
  assert.deepEqual(next.placements[0]!.position, { x: 10, y: 20 });
  assert.deepEqual(next.placements[1], area.placements[1], 'another card of the old version keeps it');
});
