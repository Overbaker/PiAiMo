// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceGuidance } from '../src/workspace/index.js';

// aimo-run-latency-economy D19: OpenSpec stays available but is no longer prescribed for every task.
test('workspace guidance offers OpenSpec on request instead of prescribing it', () => {
  assert.match(workspaceGuidance, /OpenSpec skills are available when the person asks for planning, proposals or specs, or when the work spans several sessions; ordinary modeling and host tasks do not write OpenSpec artifacts\./);
  assert.doesNotMatch(workspaceGuidance, /design ledger/);
  assert.doesNotMatch(workspaceGuidance, /Use the project skills listed below for OpenSpec work/);
  // The sandbox description and the host-effects rule are unchanged.
  assert.match(workspaceGuidance, /isolated sandbox/);
  assert.match(workspaceGuidance, /Host effects still go only through the AiMo execution tools and the working set\./);
});
