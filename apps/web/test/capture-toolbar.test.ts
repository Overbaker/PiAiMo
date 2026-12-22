// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Artifact, AuthSession, CanvasDocumentActionReceipt, CanvasTaskArea, Device, TargetAddress, TargetList } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { captureToolState, toolForKey } from '../src/design-canvas/canvas-tools.js';
import { canvasToolsTextByLocale } from '../src/design-canvas/canvas-tools.text.js';
import { CaptureToolButton } from '../src/design-canvas/tool-rail.js';
import { TooltipProvider } from '../src/ui/tooltip.js';
import { captureRhinoViewForTurn, captureSources, VIEW_CAPTURE_MEDIA_TYPE, viewCaptureMenuItems } from '../src/design-canvas/view-capture.js';
import { undoCaptureReference } from '../src/design-canvas/host-capture.js';

const target = (documentId: string): TargetAddress => ({
  kind: 'host_selector', deviceId: 'pc', hostInstanceId: '11111111-1111-4111-8111-111111111111',
  targetKind: 'Rhino', scope: 'RhinoDocument', documentId,
} as TargetAddress);
const first = target('22222222-2222-4222-8222-222222222222'), second = target('33333333-3333-4333-8333-333333333333');
const devices = [{ deviceId: 'pc', connectionState: 'online' }] as Device[];
const targetLists = [{ deviceId: 'pc', targets: [
  { target: first, displayName: 'Tower.3dm', availability: 'Ready' },
  { target: second, displayName: 'Podium.3dm', availability: 'Ready' },
] }] as TargetList[];

test('capture toolbar states: zero, one, many and busy; no tool mode or shortcut', () => {
  for (const [sourceCount, busy, disabled, menu] of [[0, false, true, false], [1, false, false, false], [2, false, false, true], [1, true, true, false], [2, true, true, true]] as const) {
    const spec = captureToolState(sourceCount, busy);
    assert.equal(spec.disabled, disabled); assert.equal(spec.hasMenu, menu);
    const html = renderToStaticMarkup(h(TooltipProvider, {}, h(CaptureToolButton, { action: { sourceCount, busy, onClick: () => {} } })));
    assert.equal(/disabled=""/.test(html), disabled);
    assert.equal(/aria-haspopup="menu"/.test(html), menu);
    assert.match(html, new RegExp(`aria-busy="${busy}"`));
    assert.match(html, /aria-label="截取 Rhino 视图"/);
    assert.match(html, /width="20" height="20"/);
    assert.doesNotMatch(html, /aria-pressed|aria-keyshortcuts|data-tool=/);
    if (busy) assert.match(html, /animate-spin/);
  }
  assert.equal(captureToolState(1, false).icon, 'screenshot_region');
  assert.equal(captureToolState(0, false).title, canvasToolsTextByLocale.zh.captureUnavailable);
  assert.match(canvasToolsTextByLocale.en.captureUnavailable, /Ctrl\+Shift\+C/);
  assert.equal(canvasToolsTextByLocale.en.capture, 'Capture Rhino view');
  assert.equal(toolForKey('s'), undefined);
});

test('toolbar sources include unplaced ready documents, deduplicate cards and exclude busy/offline/non-Rhino targets', () => {
  const state = { devices, targetLists };
  const area = { placements: [{ placementId: 'doc', resourceRef: { kind: 'document', resourceId: 'd', label: 'Tower card', target: first } }] } as CanvasTaskArea;
  assert.deepEqual(captureSources(state, undefined), []);
  assert.deepEqual(captureSources(state, undefined, true).map(source => source.label), ['Tower.3dm', 'Podium.3dm']);
  assert.deepEqual(captureSources(state, area, true).map(source => source.label), ['Tower card', 'Podium.3dm']);
  assert.equal(captureSources({ ...state, devices: [{ ...devices[0], connectionState: 'offline' }] as Device[] }, area, true).length, 0);
  const filtered = { devices, targetLists: [{ ...targetLists[0], targets: [
    { ...targetLists[0]!.targets[0], availability: 'Busy' },
    { ...targetLists[0]!.targets[1], target: { ...second, targetKind: 'Grasshopper', scope: 'GhDocument' } },
  ] }] as TargetList[] };
  assert.equal(captureSources(filtered, area, true).length, 0);
  const sources = captureSources(state, undefined, true), chosen: unknown[] = [];
  const menu = viewCaptureMenuItems(sources, (source, labels) => chosen.push([source.target, labels]));
  assert.match(menu[0]!.label, /Tower\.3dm/); assert.match(menu[2]!.label, /Podium\.3dm/);
  menu[2]!.action(); assert.deepEqual(chosen, [[second, true]]);
});

test('toolbar capture places and references the image in its origin area; the shared undo keeps the card', async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient();
  api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', placements: [], workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, collapsed: false, createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z', draft: { intent: '', references: [] } } as CanvasTaskArea;
  const image = { artifactId: 'toolbar-png', version: 1 }, record = { artifactId: 'toolbar-record', version: 1 };
  const receipt = { action: 'view_capture', executionId: 'e', observation: targetLists[0], artifactRefs: [image, record], viewCaptureRef: record, message: 'ok' } as CanvasDocumentActionReceipt;
  let captureCalls = 0, fail = false;
  api.request = async <T>(operation: string, options?: { body?: unknown; params?: { id: string } }) => {
    if (operation === 'executeCanvasDocumentAction') {
      captureCalls++;
      if (fail) throw new Error('capture failed');
      assert.equal((options!.body as { labelSelection: boolean }).labelSelection, true);
      return structuredClone(receipt) as T;
    }
    if (operation === 'getArtifact') return { artifactId: options!.params!.id, version: 1, projectId: 'project', name: 'Perspective.png', mediaType: options!.params!.id === record.artifactId ? VIEW_CAPTURE_MEDIA_TYPE : 'image/png', availability: 'available', parentRefs: options!.params!.id === record.artifactId ? [image] : [], createdAt: area.createdAt } as Artifact as T;
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [], updatedAt: area.updatedAt } as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...(options!.body as Partial<CanvasTaskArea>), revision: area.revision + 1 }; return structuredClone(area) as T; }
    if (operation === 'listCanvasTaskAreas') return { areas: [structuredClone(area)] } as T;
    throw new Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); t.after(() => controller.dispose());
  controller.state.areas = [area]; controller.state.devices = devices; controller.state.targetLists = targetLists; controller.selectArea('a');
  assert.deepEqual(await captureRhinoViewForTurn(controller, 'a', first, true, { x: 240, y: -80 }), image);
  assert.equal(captureCalls, 1);
  assert.deepEqual(controller.active!.placements[0]!.position, { x: 240, y: -80 });
  assert.deepEqual(controller.active!.draft.references.map(card => card.artifactRef), [image]);
  assert.deepEqual(controller.state.hostCapture?.recordRef, record);
  assert.match(controller.state.hostCaptureMessage!, /已放置 Rhino 视图截图/);
  await undoCaptureReference(controller, controller.state.hostCapture!);
  assert.equal(controller.active!.draft.references.length, 0);
  assert.equal(controller.active!.placements.length, 1);
  fail = true;
  await assert.rejects(captureRhinoViewForTurn(controller, 'a', first, true, { x: 0, y: 0 }), /capture failed/);
  assert.equal(controller.active!.draft.references.length, 0, 'failure adds no reference');
});
