// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../src/app.ts', import.meta.url), 'utf8');
const controller = readFileSync(new URL('../src/design-canvas/controller.ts', import.meta.url), 'utf8');

test('the canvas is the only project workspace; no legacy shell remains behind it', () => {
  for (const obsolete of [
    'conversation-panel',
    'WorkspaceTabs',
    'ConversationLayout',
    'LinkedWorkbench',
    'WorkbenchInspector',
    'MessageThread',
    'function renderRun(',
    'function renderInput(',
    'function myDevicesDialog(',
    'function buildShell(',
    'BoardDraft',
    'settings:',
    'showRun:',
    'devices:',
  ]) assert.equal(source.includes(obsolete), false, `legacy shell remains: ${obsolete}`);
  for (const removed of ['conversation-layout', 'linked-workbench', 'workbench-inspector', 'workspace-tabs', 'message-thread', 'board-view', 'working-set-view'])
    assert.equal(existsSync(new URL(`../src/${removed}.ts`, import.meta.url)), false, `legacy module remains: ${removed}`);

  // The home page and the canvas render through one shared React root.
  assert.match(source, /appRoot\.showCanvas\(designCanvasHost, createCanvasView\(/);
  assert.match(source, /appRoot\.showLanding\(mount, /);
  assert.match(source, /designCanvas\?\.dispose\(\)/);
  assert.match(source, /openArtifactViewer\(controller, artifact\)/);

  // Device management and run detail are canvas surfaces, not host callbacks into a hidden panel.
  const integration = controller.slice(controller.indexOf('export interface CanvasIntegration'), controller.indexOf('}', controller.indexOf('export interface CanvasIntegration')));
  for (const callback of ['settings?', 'devices?', 'showRun?']) assert.equal(integration.includes(callback), false, `legacy integration remains: ${callback}`);
});
