// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';
import { assertContract } from '@aimo/contracts';
import { fixture } from './durable-conversations-fixture.js';
import { DurableRuns } from '../src/durable/runs.js';
import { bytesHash } from '../src/store.js';
import { Harness, MemoryStorage, createModels, createRegistry, fauxProvider, BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';

test('artifact.available projects the exact capture path and keeps older path-less events readable', async () => {
  const f = await fixture();
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Capture', runtime: 'durable-1' });
    const root = await harness.root(BACKGROUND_CONTEXT);
    const context = { tenant: f.project.projectId, projectId: f.project.projectId, principalId: f.actor.principalId, conversationId: conversation.conversationId };
    const runs = new DurableRuns(f.service, { harness, host: {}, receipts: { submit: async () => ({}) } } as never);
    const run = await runs.start(context, String(root.id), { clientRequestId: 'capture', intent: 'Capture the restored building', boardId: f.project.defaultBoardId,
      expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    f.service.store.put('execution', 'capture-execution', { submit: { projectId: context.projectId, runId: run.runId }, snapshot: {} });
    const bytes = Buffer.from('fixture-image');
    const ticket = f.service.artifacts.create(f.actor, context.projectId, { name: 'Rhino Perspective capture.png', kind: 'image', mediaType: 'image/png',
      purpose: 'execution_output', parentRefs: [], sourceRunId: run.runId, sourceExecutionId: 'capture-execution', size: bytes.length });
    await f.service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as IncomingMessage);
    const ref = f.service.artifacts.complete(f.actor, ticket.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }).artifactRef;
    const events = f.service.store.replay(context.conversationId, 0).filter(event => event.type === 'artifact.available');
    assert.equal(events.length, 1);
    const event = events[0]!;
    assertContract('ProductEvent', event);
    assert.equal(event.executionId, 'capture-execution');
    assert.deepEqual(event.payload, { ...ref, readPath: `/aimo/artifacts/${ref.artifactId}/1/Rhino Perspective capture.png` });
    assertContract('ProductEvent', { ...event, payload: ref });
    assert.equal(faux.state.callCount, 0);
  } finally { await harness.close(BACKGROUND_CONTEXT); await f.close(); }
});
