// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasCaptureReceived, CanvasTaskArea, AuthSession } from '@aimo/contracts/web';
import { CaptureDestinationRegistration, captureHttp, undoCaptureReference } from '../src/design-canvas/host-capture.js';

test('only the focused registration writes; heartbeat stops on blur and disposal deletes its own tab', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let focused = 'a'; const puts: string[] = [], deletes: string[] = [];
  const make = (id: string) => new CaptureDestinationRegistration({ focused: () => focused === id, current: () => ({ projectId: id, areaId: 'area', deviceIds: ['device'] }), put: async (_, value) => { puts.push(value.projectId); }, remove: async (_, tab) => { deletes.push(tab); }, changed: () => {} }, id);
  const a = make('a'), b = make('b'); a.focus(); b.focus();
  context.mock.timers.tick(999); assert.deepEqual(puts, []);
  context.mock.timers.tick(1); await Promise.resolve(); assert.deepEqual(puts, ['a']);
  focused = 'b'; a.focus(); b.focus(); context.mock.timers.tick(1000); await Promise.resolve();
  context.mock.timers.tick(30_000); await Promise.resolve(); assert.deepEqual(puts, ['a', 'b', 'b']);
  a.dispose(); b.dispose(); assert.deepEqual(deletes, ['a', 'b']);
});
test('undo removes only capture references and preserves placements and other references', async () => {
  const payload = { projectId: 'p', areaId: 'a', recordRef: { artifactId: 'record', version: 1 }, imageRef: { artifactId: 'image', version: 1 }, deviceId: 'd', captureId: 'capture' } as CanvasCaptureReceived;
  const area = { placements: [{ placementId: 'image' }], draft: { references: [{ cardId: 'image', artifactRef: payload.imageRef }, { cardId: 'record', artifactRef: payload.recordRef }, { cardId: 'other', artifactRef: { artifactId: 'other', version: 1 } }] } } as CanvasTaskArea;
  const removed: string[] = [];
  await undoCaptureReference({ reconcileUnsavedArea: async () => area, unreference: async id => { removed.push(id); } }, payload);
  assert.deepEqual(removed, ['image', 'record']); assert.equal(area.placements.length, 1);
});
test('additive HTTP requests preserve CSRF, credentials, tab-scoped unload and response errors', async () => {
  let request: RequestInit | undefined;
  const transport = async (_: unknown, init?: RequestInit) => { request = init; return new Response(null, { status: 204 }); };
  await captureHttp({ session: { csrfToken: 'secret' } as AuthSession }, '/api/v1/devices/d/capture-destination?tabId=tab', 'DELETE', undefined, true, transport as typeof fetch);
  assert.equal(request?.credentials, 'same-origin'); assert.equal(request?.keepalive, true); assert.equal((request?.headers as Record<string, string>)['X-CSRF-Token'], 'secret');
  assert.equal(request?.body, undefined);
});

test('capture and IFC events refresh artifacts without inventing a run id', async () => {
  const { eventChange } = await import('../src/design-canvas/run-events.js');
  const payload = { imageRef: { artifactId: 'image', version: 1 }, recordRef: { artifactId: 'record', version: 1 } };
  const change = eventChange({ type: 'canvas.capture_received', payload } as never)!;
  assert.equal(change.areas, true); assert.equal(change.runs.size, 0); assert.deepEqual(change.artifacts, [payload.imageRef, payload.recordRef]);
  assert.deepEqual(eventChange({ type: 'canvas.ifc_suggestions_changed', payload: { suggestionRefs: [payload.recordRef] } } as never)?.artifacts, [payload.recordRef]);
});
test('selection-only dock references deduplicate and do not duplicate an image capture', async () => {
  const { selectionReferences } = await import('../src/design-canvas/dialogue-dock.js');
  const { readFileSync } = await import('node:fs');
  const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-no-image.json', import.meta.url), 'utf8'));
  const ref = { cardId: 'record', artifactRef: { artifactId: 'record', version: 1 } };
  const area = { draft: { references: [ref, ref] } } as CanvasTaskArea;
  assert.equal(selectionReferences(area, { 'record@1': record }).length, 1);
  assert.equal(selectionReferences(area, { 'record@1': { ...record, imageRef: { artifactId: 'image', version: 1 } } }).length, 0);
});
test('select in host sends only the requested ids with selectionOnly and the original record', async () => {
  const { selectCaptureObjects } = await import('../src/design-canvas/view-capture.js');
  const { readFileSync } = await import('node:fs');
  const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8'));
  const target = { kind: 'host_selector', ...record.document, scope: 'RhinoDocument', targetGeneration: 1 };
  const requests: unknown[] = [];
  const controller = { loadCaptureRecord: async () => record, state: { devices: [{ deviceId: record.document.deviceId, connectionState: 'online' }], targetLists: [{ deviceId: record.document.deviceId, targets: [{ target, availability: 'Ready' }] }] }, documentAction: async (...args: unknown[]) => { requests.push(args); return { action: 'view_restore', message: 'Selected' }; } };
  await selectCaptureObjects(controller as never, { artifactId: 'record', version: 1 }, [record.selection.objects[0].id], 'area');
  assert.deepEqual(requests, [[target, 'view_restore', { artifactRef: { artifactId: 'record', version: 1 }, objectIds: [record.selection.objects[0].id], selectionOnly: true, originAreaId: 'area' }]]);
});

test('undo capture uses the current draft when there is no unsaved area to reconcile', async () => {
  const removed: string[] = [], ref = { artifactId: 'record', version: 1 };
  const area = { areaId: 'area', draft: { references: [{ cardId: 'record-card', artifactRef: ref }] } } as CanvasTaskArea;
  await undoCaptureReference({ state: { areas: [area] } as never, reconcileUnsavedArea: async () => undefined, unreference: async id => { removed.push(id); } }, { areaId: 'area', recordRef: ref } as CanvasCaptureReceived);
  assert.deepEqual(removed, ['record-card']);
});

test('another tab winning the destination clears status and heartbeat even before a delayed browser blur', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let puts = 0, active = false;
  const registration = new CaptureDestinationRegistration({ focused: () => true, current: () => ({ projectId: 'project', areaId: 'area', deviceIds: ['device'] }),
    put: async () => { puts++; }, remove: async () => {}, changed: value => { active = value; } });
  registration.focus(); context.mock.timers.tick(1000); await new Promise(resolve => setImmediate(resolve));
  assert.equal(puts, 1); assert.equal(active, true);
  registration.supersede(); context.mock.timers.tick(60_000); await registration.register();
  assert.equal(active, false); assert.equal(puts, 1);
  registration.focus(); context.mock.timers.tick(1000); await new Promise(resolve => setImmediate(resolve));
  assert.equal(puts, 2); assert.equal(active, true); registration.dispose();
});

test('a superseded registration never announces a delayed successful PUT', async () => {
  let finish!: () => void, announcements = 0;
  const registration = new CaptureDestinationRegistration({ focused: () => true, current: () => ({ projectId: 'p', areaId: 'a', deviceIds: ['d'] }),
    put: () => new Promise<void>(resolve => { finish = resolve; }), remove: async () => {}, changed: () => {}, acquired: () => { announcements++; },
  } as import('../src/design-canvas/host-capture.js').DestinationPort);
  const first = registration.register(); finish(); await first; assert.equal(announcements, 1);
  const pending = registration.register(); registration.supersede(); finish(); await pending;
  assert.equal(announcements, 1); registration.dispose();
});

test('failed destination acquisition never causes an unload DELETE, and disposal is idempotent', async () => {
  let deletes = 0;
  const registration = new CaptureDestinationRegistration({ focused: () => true,
    current: () => ({ projectId: 'p', areaId: 'a', deviceIds: ['d'] }),
    put: async () => { throw Error('destination unavailable'); }, remove: async () => { deletes++; }, changed: () => {},
  });
  await registration.register(); registration.dispose(); registration.dispose();
  assert.equal(deletes, 0);
});

test('a destination acquired after disposal is removed exactly once', async () => {
  let finish!: () => void, deletes = 0;
  const registration = new CaptureDestinationRegistration({ focused: () => true,
    current: () => ({ projectId: 'p', areaId: 'a', deviceIds: ['d'] }),
    put: () => new Promise<void>(resolve => { finish = resolve; }), remove: async () => { deletes++; }, changed: () => {},
  });
  const pending = registration.register(); registration.dispose(); finish(); await pending; registration.dispose();
  assert.equal(deletes, 1);
});
