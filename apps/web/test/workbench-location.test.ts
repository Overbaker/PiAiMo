// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readWorkbenchLocation, workbenchUrl } from '../src/workbench-location.js';
test('deep links round trip exact identities without accepting malformed targets', () => {
  const location = { projectId: 'p-1', boardId: 'b-2', cardId: 'card:3' };
  const url = workbenchUrl('https://aimo.example/', location); assert.deepEqual(readWorkbenchLocation(new URL(url).hash), location);
  assert.deepEqual(readWorkbenchLocation('#project=p&board=b&run=r'), { projectId: 'p', boardId: 'b', runId: 'r' });
  assert.throws(() => readWorkbenchLocation('#project=p&board=b&card=x&run=r'));
  assert.throws(() => readWorkbenchLocation('#project=p&board=%2Fsecret'));
  assert.equal(readWorkbenchLocation(''), null);
});
