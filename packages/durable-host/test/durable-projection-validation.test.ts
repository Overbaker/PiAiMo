// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableProjector } from '../src/projection/projector.js';
import type { ProjectionEventDraft } from '../src/projection/projector-store.js';
import { ProjectionValidationError } from '../src/projection/validation-error.js';
import { conversationId, projectionFixture, timestamp } from './durable-projector-fixture.js';

test('an invalid event reports its type and validation path once without scheduling retries or advancing its checkpoint', async () => {
  const f = projectionFixture();
  const errors: unknown[] = [];
  let scheduled = 0;
  let valid = false;
  const draft = () => ({ eventId: 'invalid-question', conversationId, runId: 'run', occurredAt: new Date(timestamp).toISOString(),
    type: 'input.requested', payload: { inputRequestId: 'question', inputRevision: 1, runId: 'run', createdAt: new Date(timestamp).toISOString(),
      status: 'open', blocking: true, questions: [{ questionId: 'choice', kind: 'choice', prompt: 'File?', required: true,
        options: [{ optionId: valid ? 'option-1' : 'Useful Form Export.3dm', label: 'Useful Form Export.3dm' }] }] },
  }) as ProjectionEventDraft;
  const projector = new DurableProjector(conversationId, f.source, f.eventStore, { ...f.mapping, questions: () => [draft()] }, () => timestamp,
    error => { errors.push(error); }, { schedule() { scheduled++; return () => {}; } });
  try {
    await projector.start();
    f.documents['aimo.questions'] = { requests: { question: {} } };
    for (let index = 0; index < 3; index++) await assert.rejects(projector.wake(), ProjectionValidationError);
    assert.equal(errors.length, 1);
    const error = errors[0] as ProjectionValidationError;
    assert.equal(error.eventType, 'input.requested');
    assert.equal(error.eventId, 'invalid-question');
    assert.match(error.message, /input\.requested/);
    assert.match(error.message, /\/payload\/questions\/0\/options\/0\/optionId/);
    assert.equal(scheduled, 0);
    assert.equal(f.store.cursor(conversationId), 0);
    assert.equal(f.eventStore.checkpoint(conversationId).documents['aimo.questions'], undefined);
    assert.equal(f.store.db.prepare('SELECT count(*) AS total FROM durable_event_identity').get()!.total, 0);
    valid = true;
    await projector.wake();
    assert.equal(f.store.cursor(conversationId), 1);
    assert.ok(f.eventStore.checkpoint(conversationId).documents['aimo.questions']);
    assert.equal(errors.length, 1);
  } finally { await projector.stop(); await f.close(); }
});
