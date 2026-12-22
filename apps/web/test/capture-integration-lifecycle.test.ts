// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import type { AuthSession, CanvasTaskArea } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { HostCaptureStatus } from '../src/design-canvas/host-capture.js';
import { useIfcSuggestions } from '../src/design-canvas/ifc-integration.js';

/** Mount effects without a DOM; cleanup runs the same callbacks as component unmount. */
function mountEffects(render: () => unknown): () => void {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H, effects: Array<() => void | (() => void)> = [];
  internals.H = {
    useState: (initial: unknown) => [initial, () => {}],
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useCallback: (callback: unknown) => callback,
    useEffect: (effect: () => void | (() => void)) => { effects.push(effect); },
  };
  try { render(); } finally { internals.H = previous; }
  const cleanups = effects.map(effect => effect());
  return () => { for (const cleanup of cleanups) cleanup?.(); };
}
function canvas() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [{ areaId: 'area', projectId: 'project', boardId: 'board', draft: { intent: '', references: [] }, discussionRefs: [] } as unknown as CanvasTaskArea];
  controller.state.activeAreaId = 'area';
  controller.state.devices = [{ deviceId: 'device', connectionState: 'online' } as never];
  return controller;
}

test('focused registration only leases the destination; it never creates or edits a discussion', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window'), oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => true }) });
  const controller = canvas(), requests: string[] = [];
  controller.api.request = async () => { throw Error('Registration must not mutate the canvas'); };
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => { requests.push(`${init.method} ${url}`); return new Response(null, { status: 204 }); });
  let cleanup = () => {};
  try {
    cleanup = mountEffects(() => HostCaptureStatus({ controller }));
    context.mock.timers.tick(1000); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, ['PUT /api/v1/devices/device/capture-destination']);
    assert.deepEqual(controller.active?.discussionRefs, []);
    controller.api.session = null; cleanup(); cleanup = () => {};
    assert.equal(requests.length, 1, 'logout cannot issue an unauthenticated cleanup request');
  } finally {
    cleanup(); controller.dispose();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('IFC reads require an area in the current project and abort on unmount before fetching artifacts', async context => {
  const controller = canvas(); let requests = 0, signal: AbortSignal | undefined, finish!: (response: Response) => void;
  controller.api.request = async () => { throw Error('No artifact fetch may follow unmount'); };
  context.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => { requests++; signal = init.signal as AbortSignal; return new Promise<Response>(resolve => { finish = resolve; }); });
  try {
    controller.active!.projectId = 'another-project';
    mountEffects(() => useIfcSuggestions(controller, 'area'))(); assert.equal(requests, 0);
    controller.active!.projectId = 'project';
    const cleanup = mountEffects(() => useIfcSuggestions(controller, 'area')); assert.equal(requests, 1);
    cleanup(); assert.equal(signal?.aborted, true);
    finish(Response.json({ suggestions: [{ artifactRef: { artifactId: 'suggestion', version: 1 } }] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1); assert.equal(controller.state.error, undefined);
  } finally { controller.dispose(); }
});
