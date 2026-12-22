// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
// @ts-ignore JS checker is also an executable standalone guard.
import { boundaryViolations, check } from '../scripts/check-boundaries.mjs';

test('dependency guard rejects forbidden imports before accepting the real module', () => {
  for (const text of ["import { Cloud } from '../../../apps/cloud/src/main.js';", "import { Pi } from '@earendil-works/pi-coding-agent';", "export { SqliteMemoryStore } from '../sqlite/index.js';"]) assert.ok(boundaryViolations('src/core/index.ts', text).length > 0);
  assert.deepEqual(check(fileURLToPath(new URL('..', import.meta.url))), []);
});
