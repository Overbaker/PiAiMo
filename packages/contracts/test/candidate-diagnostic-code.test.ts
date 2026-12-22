// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSchema, schemas } from '../src/index.js';

test('candidate diagnostic codes preserve routing names and accept exactly 64 characters', () => {
  const validation = (code: string) => ({ validation: 'errors', diagnostics: [{ line: 1, column: 1, code, message: 'compiler diagnostic', severity: 'error' }], references: {}, hostVersion: 'unknown' });
  for (const code of ['CS0103', 'gh_types_in_rhino_lane', 'x'.repeat(64)]) assertSchema(schemas.CandidateValidation, validation(code));
  assert.throws(() => assertSchema(schemas.CandidateValidation, validation('x'.repeat(65))));
});
