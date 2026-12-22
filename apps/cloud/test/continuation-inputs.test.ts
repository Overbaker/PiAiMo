// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Artifact, ArtifactRef } from '@aimo/contracts';
import type { RunRecord } from '../src/records.js';
import { Store, id, now } from '../src/store.js';
import { VisualWorkflow } from '../src/visual-workflow.js';

/**
 * Replays the 2026-09-14 conversation 46bf1486: run 1 analyses an uploaded reference image, run 3
 * is the bare "继续" that arrives without it, and [134] re-reads the image.
 */
function fixture(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'aimo-continuation-'));
  const store = new Store(path, true);
  t.after(() => { store.close(); rmSync(path, { recursive: true, force: true }); });
  const visual = new VisualWorkflow(store);
  const conversationId = id();
  const projectId = 'project';

  let clock = 0;
  const stamp = () => new Date(Date.parse(now()) + (clock += 1000)).toISOString();

  const uploaded = (owner = projectId): ArtifactRef => {
    const ref = { artifactId: id(), version: 1 };
    // The user's own upload: no sourceRunId, origin 'uploaded'.
    store.put('artifact', ref.artifactId + ':1', { ...ref, projectId: owner, kind: 'image', mediaType: 'image/png', origin: 'uploaded', availability: 'available', previewRefs: [], parentRefs: [], createdAt: now() } satisfies Partial<Artifact> as Artifact);
    return ref;
  };
  const run = (intent: string, frozenInputRefs: ArtifactRef[] = [], conversation = conversationId): RunRecord => {
    const record = { projectId, principalId: 'alice', run: { runId: id(), conversationId: conversation, acceptedAt: stamp(), frozenInput: { intent }, frozenInputRefs, artifactRefs: [] } } as unknown as RunRecord;
    store.put('run', record.run.runId, record);
    return record;
  };
  const read = (record: RunRecord, ref: ArtifactRef) => visual.authorizesPriorInput(record, store.require<Artifact>('artifact', ref.artifactId + ':' + ref.version));
  return { store, visual, conversationId, uploaded, run, read };
}

test('D3 a continuation can read the reference image the user gave this task', t => {
  const f = fixture(t);
  const reference = f.uploaded();
  f.run('请分析所选参考图中的空间布局、采光和动线，并给出改进建议。', [reference]);
  f.run('在rhino中建模', [reference]);
  const continuation = f.run('继续');

  assert.equal(f.read(continuation, reference), true, '[134] must no longer be artifact_forbidden');
});

test('D3 the grant is read-only and adds nothing to the working set', t => {
  const f = fixture(t);
  const reference = f.uploaded();
  const first = f.run('分析这张参考图', [reference]);
  const continuation = f.run('继续');
  assert.equal(f.read(continuation, reference), true);

  // Nothing about scope changed: the continuation still froze no inputs of its own, and no
  // working-set record was created as a side effect of reading.
  assert.deepEqual(continuation.run.frozenInputRefs, []);
  assert.deepEqual(f.store.all('working_set'), []);
  assert.deepEqual(f.store.all('working_set_proposal'), []);
  assert.equal(continuation.run.selectedTarget, undefined);
  assert.equal(first.run.frozenInputRefs.length, 1, 'the earlier run keeps its own frozen evidence');
});

test('D3 a non-continuation turn gains nothing', t => {
  const f = fixture(t);
  const reference = f.uploaded();
  f.run('分析这张参考图', [reference]);
  const fresh = f.run('给我做一个完全不同的方案');

  assert.equal(f.read(fresh, reference), false, 'only an explicit continuation inherits the read');
});

test('D3 another conversation and a later upload stay forbidden', t => {
  const f = fixture(t);
  const reference = f.uploaded();
  f.run('分析这张参考图', [reference], id());
  const continuation = f.run('继续');
  assert.equal(f.read(continuation, reference), false, 'another conversation is not this task chain');

  const laterUpload = f.uploaded();
  assert.equal(f.read(continuation, laterUpload), false, 'an unrecorded upload is not inherited');
});

test('D3 an input frozen only by a later run is not readable from an earlier continuation', t => {
  const f = fixture(t);
  const reference = f.uploaded();
  const continuation = f.run('继续');
  f.run('分析这张参考图', [reference]);

  assert.equal(f.read(continuation, reference), false, 'the grant looks backwards only');
});

test('D3 another project stays forbidden even inside the same conversation', t => {
  const f = fixture(t);
  const foreign = f.uploaded('other-project');
  f.run('分析这张参考图', [foreign]);
  const continuation = f.run('继续');

  assert.equal(f.read(continuation, foreign), false);
});
