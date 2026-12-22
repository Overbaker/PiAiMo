// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { featureSelected } from '../src/design-canvas/conversation-view.js';

test('experience UI follows the installed aimo-experience profile name and exact conversation selection', () => {
  const core = { runtime: 'durable-1' as const, extensions: ['aimo-core'] };
  const memory = { ...core, extensions: ['aimo-core', 'aimo-knowledge', 'aimo-experience'] };
  assert.equal(featureSelected(core, 'experience-memory'), false);
  assert.equal(featureSelected(memory, 'experience-memory'), true);
  assert.equal(featureSelected(core, 'experience-memory', { revision: 1, extensions: memory.extensions }), false);
  assert.equal(featureSelected(undefined, 'experience-memory', { revision: 1, extensions: memory.extensions }, 'durable-1'), true);
  assert.equal(featureSelected({ ...memory, extensions: ['aimo-core'] }, 'experience-memory'), false);
  assert.equal(featureSelected({ runtime: 'legacy-0.85', extensions: [] }, 'experience-memory'), true);
  assert.equal(featureSelected(core, 'workers'), false); assert.equal(featureSelected(core, 'design-workflows'), false);
});
