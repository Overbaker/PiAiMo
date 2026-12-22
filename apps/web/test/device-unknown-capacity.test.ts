// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Device } from '@aimo/contracts/web';
import { StatusBar, UnknownCapacityStatus } from '../src/design-canvas/status-bar.js';

test('device status shows unknown writes under reconciliation and clears when capacity is released', () => {
  const device: Device = { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Rhino', connectionState: 'online', connectorVersion: '1.0.0', observedAt: null };
  const render = (patch: Partial<Device>) => renderToStaticMarkup(h(UnknownCapacityStatus, { device: { ...device, ...patch } }));
  assert.match(render({ unknownCapacity: 3 }), /有 3 项模型修改正在核对结果/);
  assert.match(render({ unknownCapacity: 1, connectionState: 'offline' }), /有 1 项模型修改正在核对结果/);
  assert.equal(render({ unknownCapacity: 0 }), '');
  assert.equal(render({}), '', 'older Cloud responses have no warning');
});


test('device trigger announces reconciliation count, with a compact badge and an external live region', () => {
  const device: Device = { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Rhino', connectionState: 'online', connectorVersion: '1', observedAt: null, unknownCapacity: 3 };
  const state = { devicesOpen: false, devices: [] };
  const controller = { subscribe: () => () => {}, snapshot: () => state } as any;
  const html = renderToStaticMarkup(h(StatusBar, { controller, devices: [device], decisions: [], onOpenTimeline() {}, onFocusDecision() {}, viewMode: 'detail', onViewMode() {} } as any));
  const trigger = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(m => m[0]).find(s => s.includes('设备：'))!;
  assert.match(trigger, /aria-label="[^"]*有 3 项模型修改正在核对结果/);
  assert.match(trigger, />核对中 3</);
  assert.doesNotMatch(trigger, /role="status"/);
  assert.match(html.replace(trigger, ''), /role="status"[^>]*>有 3 项模型修改正在核对结果</);
  assert.doesNotMatch(renderToStaticMarkup(h(UnknownCapacityStatus, { device })), /role="status"/);
});
