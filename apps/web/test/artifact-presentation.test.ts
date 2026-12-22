// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact } from '@aimo/contracts/web';
import { artifactPresentation, presentationLabel } from '../src/artifact-presentation.js';

test('same file types have explicit presentation and unknown metadata never implies delivery', () => {
  for (const [name, kind] of [['source.cs', 'code'], ['view.png', 'image'], ['data.json', 'json']] as const) {
    const intermediate = { name, kind, origin: 'generated', presentation: 'intermediate' } as Artifact;
    assert.equal(presentationLabel(intermediate), '中间产物');
    assert.equal(presentationLabel({ ...intermediate, presentation: 'deliverable' } as Artifact), '成果');
  }
  assert.equal(artifactPresentation(undefined), 'intermediate');
  assert.equal(artifactPresentation({ origin: 'generated' } as Artifact), 'intermediate');
  assert.equal(artifactPresentation({ origin: 'uploaded' } as Artifact), 'reference');
});
