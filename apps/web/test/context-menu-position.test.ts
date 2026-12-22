// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { ContextMenu } from '../src/design-canvas/context-menu.js';

test('the pointer anchor shares the body portal so a transformed drawer cannot offset it', () => {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previousDispatcher = internals.H, previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document'), previousElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const body = { nodeType: 1 }, state = { x: 1280, y: 320, targetType: 'node' as const,
    groups: [{ id: 'file', items: [{ id: 'place', label: 'Place', action() {} }] }] };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { body, activeElement: null } });
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
  internals.H = { useRef: (current: unknown) => ({ current }) };
  try {
    const portal = ContextMenu({ state, onClose() {} }) as any;
    assert.equal(portal.$$typeof, Symbol.for('react.portal'));
    assert.equal(portal.containerInfo, body);
    const trigger = portal.children.props.children[0];
    assert.deepEqual(trigger.props.children.props.style, { position: 'fixed', left: 1280, top: 320, width: 0, height: 0 });
    assert.equal(portal.children.props.children[1].props['aria-label'], '卡片操作');
    assert.equal(ContextMenu({ state: { ...state, groups: [] }, onClose() {} }), null);
  } finally {
    internals.H = previousDispatcher;
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousElement) Object.defineProperty(globalThis, 'HTMLElement', previousElement);
    else Reflect.deleteProperty(globalThis, 'HTMLElement');
  }
});
