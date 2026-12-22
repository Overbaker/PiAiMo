// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { featureSelected, type OptionalFeature } from '../src/design-canvas/conversation-view.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { ApiClient } from '../src/api.js';
import type { AuthSession } from '@aimo/contracts/web';

const features: OptionalFeature[] = ['workers', 'design-workflows', 'experience-memory', 'hybrid-modeling', 'advisory-sidecar'];

test('optional project actions stay hidden until an effective profile is known', () => {
  for (const feature of features) {
    assert.equal(featureSelected(undefined, feature), false);
    assert.equal(featureSelected(undefined, feature, { revision: 0, extensions: ['aimo-core'] }), false);
    assert.equal(featureSelected(undefined, feature, { revision: 0, extensions: ['aimo-core', feature === 'experience-memory' ? 'aimo-experience' : feature] }), true);
    assert.equal(featureSelected(undefined, feature, { revision: 0, extensions: ['aimo-core'] }, 'durable-1'), false);
    assert.equal(featureSelected(undefined, feature, undefined, 'legacy-0.85'), true);
  }
});

test('a canvas without an open conversation rejects unknown-profile optional actions before HTTP', async () => {
  const api = new ApiClient();
  api.session = { principal: { principalId: 'designer' }, csrfToken: 'test-token' } as AuthSession;
  let requests = 0;
  api.request = async () => { requests++; throw new Error('Unexpected request'); };
  const controller = new DesignCanvasController(api, 'project', 'board');
  try {
    await assert.rejects(controller.newWorkflow('Hidden'), /design-workflows/);
    assert.equal(requests, 0);
    controller.state.projectExtensionProfile = { revision: 0, extensions: ['aimo-core'] };
    for (const feature of features) assert.equal(controller.featureEnabled(feature), false);
  } finally { controller.dispose(); }
});
