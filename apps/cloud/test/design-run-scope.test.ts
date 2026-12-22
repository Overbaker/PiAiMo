// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DesignBasisSnapshot, RunIntent } from '@aimo/contracts';
import { assertDesignScopeAdmission, continuingDesignInput } from '../src/design-verification/run-scope.js';

const hash = 'sha256:' + 'a'.repeat(64);
const snapshot: DesignBasisSnapshot = { scope: { projectId: 'project', sourceDigest: hash }, criteria: [], coverage: 'undefined', sourceRefs: [] };
const input: RunIntent = { clientRequestId: 'request', intent: 'Design', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], designVerification: { mode: 'delivery' } };

test('wire snapshots cannot replace authoritative acceptance and server snapshots retain exact scope', () => {
  assert.throws(() => assertDesignScopeAdmission('project', { ...input, designBasis: snapshot }), /assigned by the server/);
  assert.doesNotThrow(() => assertDesignScopeAdmission('project', input, snapshot));
  assert.throws(() => assertDesignScopeAdmission('other', input, snapshot), /requested project/);
  assert.throws(() => assertDesignScopeAdmission('project', { ...input, designVerification: { mode: 'delivery', directionId: 'alternative' } }, snapshot), /requested project/);
  assert.throws(() => assertDesignScopeAdmission('project', { ...input, designVerification: undefined }, snapshot), /requested project/);
});

test('continuation accepts current scope without mutating original frozen history', () => {
  const accepted = { ...input, designBasis: snapshot };
  const next = continuingDesignInput(accepted);
  assert.equal(next.designBasis, undefined);
  assert.deepEqual(next.designVerification, input.designVerification);
  assert.deepEqual(accepted.designBasis, snapshot);
});
