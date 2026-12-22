// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasTaskArea, CanvasVisualAction, Conversation, RunIntent, RunReceipt, Run } from '@aimo/contracts';
import type { RunRecord } from '../src/records.js';
import { DurableRuns } from '../src/durable/runs.js';
import { fixture } from './durable-conversations-fixture.js';

async function routingFixture() {
  const f = await fixture({ designWorkflows: true });
  const inputs: { content: string; requestId: string; whenBusy: string }[] = [];
  const answers: unknown[] = [];
  const stops: string[] = [];
  const nativeRequests = new Set<string>();
  let submitCalls = 0;
  let busy = false;
  const runs = new DurableRuns(f.service, {
    harness: { snapshot: async () => busy ? { run: { taskId: 1 } } : {} },
    host: { snapshot: {}, questions: { answer: async (_context: unknown, input: unknown) => { answers.push(input); return { ok: true, value: undefined }; } } },
    receipts: { submit: async (context: { conversationId: string }, input: typeof inputs[number]) => {
      submitCalls++;
      const key = JSON.stringify([context.conversationId, input.requestId]);
      if (!nativeRequests.has(key)) { nativeRequests.add(key); inputs.push(input); }
    } },
    stop: async (context: { conversationId: string }) => { stops.push(context.conversationId); },
  } as never);
  f.ports.runtimeStart.start = (context, durableId, input) => runs.start(context, durableId, input);
  f.ports.runtimeStart.read = context => runs.read(context);
  f.ports.runtimeStart.answer = (context, durableId, input) => runs.answer(context, durableId, input);
  f.ports.runtimeStart.stop = context => runs.stop(context);
  for (const name of ['submit', 'answer', 'resume', 'cancel', 'decideTaskAction', 'forkConversation', 'controlWorker'] as const) {
    f.service[name] = (() => { throw new Error(`Legacy ${name} must not run`); }) as never;
  }
  const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Canvas Durable', runtime: 'durable-1' });
  const created = await f.request(`/projects/${f.project.projectId}/task-areas`, 'POST', {
    title: 'Canvas', clientRequestId: 'area', boardId: f.project.defaultBoardId, expectedBoardRevision: 0,
  });
  if (created.status !== 200) { const error = await created.text(); await f.close(); throw new Error(error); }
  const area = await created.json() as CanvasTaskArea;
  const intent = (requestId: string): RunIntent => ({ clientRequestId: requestId, intent: 'Edit the model', boardId: area.boardId,
    expectedBoardRevision: area.boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const action = (requestId: string): CanvasVisualAction => ({ clientRequestId: requestId, conversationId: conversation.conversationId,
    expectedAreaRevision: area.revision, expectedWorkingSetRevision: f.service.getWorkingSet(f.actor, conversation.conversationId).revision,
    intent: intent(requestId) });
  const submit = async (requestId: string) => {
    const response = await f.request(`/conversations/${conversation.conversationId}/runs`, 'POST', intent(requestId));
    assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
    return await response.json() as RunReceipt;
  };
  const assertDurableOnly = () => {
    const records = f.service.store.all<RunRecord>('run');
    assert.ok(records.every(record => record.durable === true));
    assert.equal(f.service.store.all('request').length, 0);
    assert.equal(f.service.loops.size, 0);
  };
  return { ...f, conversation, area, runs, inputs, answers, stops, intent, action, submit, assertDurableOnly,
    submitCalls: () => submitCalls,
    setBusy(value: boolean) { busy = value; } };
}

test('canvas Durable submissions reuse their receipt under concurrent replay and expose projected progress through getRun', async () => {
  const f = await routingFixture();
  try {
    const action = f.action('canvas-request');
    const responses = await Promise.all(Array.from({ length: 3 }, () => f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', action)));
    for (const response of responses) assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    const values = await Promise.all(responses.map(response => response.json()));
    assert.deepEqual(values[0], values[1]); assert.deepEqual(values[1], values[2]);
    const { area, receipt } = values[0];
    assert.equal(receipt.conversationId, f.conversation.conversationId);
    assert.deepEqual(area.runRefs, [receipt.runId]);
    assert.equal(area.placements[0].resourceRef.resourceId, receipt.runId);
    assert.equal(f.inputs.length, 1); assert.equal(f.inputs[0]!.requestId, 'user:canvas-request');
    assert.equal(f.inputs[0]!.whenBusy, 'steer');
    const running = await (await f.request(`/runs/${receipt.runId}`)).json() as Run;
    assert.equal(running.phase, 'running');
    const events = f.runs.statusEvents(f.conversation.conversationId, { state: 'delivered', revision: 1, stopRevision: 0, runningExecutions: 0 }, kind => 'projected:' + kind, new Date().toISOString());
    for (const event of events) f.service.store.append(event.conversationId, event.type, event.payload, event.runId);
    const finished = await (await f.request(`/runs/${receipt.runId}`)).json() as Run;
    assert.equal(finished.phase, 'terminal'); assert.equal(finished.outcome, 'succeeded');
    const view = await (await f.request(`/conversations/${f.conversation.conversationId}`)).json() as Conversation;
    assert.equal(view.currentRun?.runId, receipt.runId);
    assert.ok(f.service.store.replay(f.conversation.conversationId, 0).some(event => event.runId === receipt.runId && event.type === 'run.finished'));
    const conflict = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', { ...action, intent: { ...action.intent, intent: 'Different work' } });
    assert.equal(conflict.status, 409); assert.equal((await conflict.json()).code, 'canvas_request_conflict');
    assert.equal(f.inputs.length, 1); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('a canvas receipt-write failure retries from persisted admission without a second Durable submission', async () => {
  const f = await routingFixture();
  try {
    const action = f.action('receipt-failure');
    const put = f.service.store.put.bind(f.service.store);
    f.service.store.put = (bucket, key, value) => { if (bucket === 'canvas_visual_action') throw new Error('Receipt unavailable'); put(bucket, key, value); };
    const first = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', action);
    f.service.store.put = put;
    assert.equal(first.status, 500); assert.equal(f.inputs.length, 1);
    assert.equal(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId).revision, 0);
    const retry = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', action);
    assert.equal(retry.status, 200); assert.equal(f.inputs.length, 1);
    assert.equal(f.service.store.all<RunRecord>('run').length, 1); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('plain submit and busy steering stay Durable, and retries submit each input once', async () => {
  const f = await routingFixture();
  try {
    const first = await f.submit('first');
    await f.submit('first');
    f.setBusy(true);
    const second = await f.submit('steering');
    await f.submit('steering');
    assert.equal(second.runId, first.runId);
    assert.deepEqual(f.inputs.map(input => [input.requestId, input.whenBusy]), [['user:first', 'steer'], ['user:steering', 'steer']]);
    assert.equal(f.submitCalls(), 2);
    assert.equal(f.service.store.all<RunRecord>('run').length, 1); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('a submission-acknowledgement write failure rolls back the run transition and retries with the same native request identity', async () => {
  const f = await routingFixture();
  try {
    const put = f.service.store.put.bind(f.service.store);
    f.service.store.put = (bucket, key, value) => {
      if (bucket === 'durable_run_request' && (value as { submitted?: boolean }).submitted) throw new Error('Acknowledgement unavailable');
      put(bucket, key, value);
    };
    const first = await f.request(`/conversations/${f.conversation.conversationId}/runs`, 'POST', f.intent('ack-failure'));
    f.service.store.put = put;
    assert.equal(first.status, 500); assert.equal(f.inputs.length, 1);
    assert.equal(f.service.store.all<RunRecord>('run')[0]!.run.phase, 'accepted');
    const retry = await f.submit('ack-failure');
    assert.equal(retry.phase, 'running'); assert.equal(f.submitCalls(), 2); assert.equal(f.inputs.length, 1);
    assert.equal(f.service.store.all<RunRecord>('run').length, 1); f.assertDurableOnly();
  } finally { await f.close(); }
});

for (const operation of ['inputs', 'task-actions/question'] as const) test(`${operation} answers the Durable question once, including duplicate HTTP requests`, async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('question-run');
    const common = { clientRequestId: 'answer', answers: [{ questionId: 'choice', kind: 'choice', optionId: 'yes' }] };
    const body = operation === 'inputs' ? { ...common, inputRequestId: 'question', inputRevision: 1 } : { ...common, expectedRevision: 1 };
    const responses = await Promise.all([f.request(`/runs/${receipt.runId}/${operation}`, 'POST', body), f.request(`/runs/${receipt.runId}/${operation}`, 'POST', body)]);
    for (const response of responses) assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
    assert.equal(f.answers.length, 1);
    assert.deepEqual(f.answers[0], { requestId: 'question', expectedRevision: 1, answers: [{ id: 'choice', answer: 'yes' }] });
    assert.equal(f.inputs.length, 1); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('resume sends a single Durable user input using the committed conversation, with revision and replay checks', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('interrupted');
    const record = f.service.store.require<RunRecord>('run', receipt.runId);
    record.run.phase = 'interrupted'; record.modelState = 'stopped';
    f.service.store.put('run', receipt.runId, record);
    const body = { resumeRequestId: 'resume', expectedRunRevision: record.run.revision };
    const responses = await Promise.all([f.request(`/runs/${receipt.runId}/resume`, 'POST', body), f.request(`/runs/${receipt.runId}/resume`, 'POST', body)]);
    for (const response of responses) assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
    assert.equal(f.inputs.length, 2); assert.match(f.inputs[1]!.requestId, /resume:.*:resume$/);
    const conflict = await f.request(`/runs/${receipt.runId}/resume`, 'POST', { ...body, expectedRunRevision: record.run.revision + 1 });
    assert.equal(conflict.status, 409); assert.equal(f.inputs.length, 2); f.assertDurableOnly();
  } finally { await f.close(); }
});

for (const operation of ['cancel', 'abort'] as const) test(`${operation} stops only the Durable runtime`, async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('stop-run');
    const path = operation === 'cancel' ? `/runs/${receipt.runId}/cancel` : `/conversations/${f.conversation.conversationId}/abort`;
    const response = await f.request(path, 'POST', operation === 'cancel' ? { clientRequestId: 'stop' } : {});
    assert.equal(response.status, operation === 'cancel' ? 202 : 204, await response.text());
    assert.deepEqual(f.stops, [f.conversation.conversationId]);
    assert.equal(f.service.store.all('execution').length, 0); f.assertDurableOnly();
  } finally { await f.close(); }
});

for (const mode of ['continue', 'fork'] as const) test(`canvas task ${mode} uses Durable conversation state and never the legacy fork or loop`, async () => {
  const f = await routingFixture();
  try {
    const firstResponse = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', f.action('source'));
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    const source = f.service.store.require<RunRecord>('run', first.receipt.runId);
    if (mode === 'continue') {
      source.run.phase = 'terminal'; source.run.outcome = 'succeeded';
      f.service.store.put('run', source.run.runId, source);
    }
    const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId);
    area.draft.taskInput = { runId: source.run.runId, placementId: area.placements[0]!.placementId };
    f.service.store.put('canvas_task_area', area.areaId, area);
    const action = { ...f.action('next'), expectedAreaRevision: area.revision,
      intent: { ...f.intent('next'), previousRunId: source.run.runId } };
    const response = await f.request(`/task-areas/${area.areaId}/actions`, 'POST', action);
    assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    const accepted = await response.json();
    assert.equal(accepted.receipt.lineage, undefined);
    if (mode === 'continue') assert.equal(accepted.receipt.conversationId, f.conversation.conversationId);
    else {
      assert.notEqual(accepted.receipt.conversationId, f.conversation.conversationId);
      assert.equal(f.http.durable.metadata.read(accepted.receipt.conversationId).runtime, 'durable-1');
      assert.equal(f.admissions.at(-1)?.fork?.durableId, '1');
    }
    assert.equal(accepted.area.draft.taskInput, undefined);
    assert.equal(f.inputs.length, 2); f.assertDurableOnly();
    const retry = await f.request(`/task-areas/${area.areaId}/actions`, 'POST', action);
    assert.equal(retry.status, 200); assert.deepEqual(await retry.json(), accepted);
    assert.equal(f.inputs.length, 2);
  } finally { await f.close(); }
});

for (const operation of ['submit', 'rerun'] as const) test(`saved design-workflow ${operation} refuses an unavailable Durable workflow extension before reaching legacy submission`, async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('source');
    f.service.store.put('design_binding_snapshot', 'binding', { bindingId: 'binding', projectId: f.project.projectId,
      principalId: 'owner', conversationId: f.conversation.conversationId, snapshotId: 'snapshot' });
    const response = await f.request(operation === 'submit' ? '/design-workflow-runs' : '/design-workflow-runs/rerun', 'POST', {
      snapshotId: 'snapshot', bindingId: 'binding', boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision,
      clientRequestId: 'workflow', ...(operation === 'rerun' ? { sourceWorkflowRunId: receipt.runId } : {}),
    });
    assert.equal(response.status, 503, JSON.stringify(await response.clone().json()));
    assert.equal((await response.json()).code, 'workflow_runtime_unavailable');
    assert.equal(f.inputs.length, 1); assert.equal(f.service.store.all('design_workflow_run').length, 0); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('frozen and foreign canvas submissions cannot enter either model runtime', async () => {
  const f = await routingFixture();
  try {
    const action = f.action('denied');
    const foreign = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', action, f.foreign);
    assert.equal(foreign.status, 403);
    f.http.durable.metadata.freeze(f.conversation.conversationId);
    const frozen = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', action);
    assert.equal(frozen.status, 409); assert.equal((await frozen.json()).code, 'conversation_frozen');
    assert.equal(f.inputs.length, 0); assert.equal(f.service.store.all<RunRecord>('run').length, 0); f.assertDurableOnly();
  } finally { await f.close(); }
});

for (const route of [
  { path: 'notices/execution/actions', body: { action: 'view_changes', clientRequestId: 'notice' } },
  { path: 'target-recovery', body: { action: 'refresh', expectedRevision: 0 } },
  { path: 'reconcile', body: { clientRequestId: 'reconcile', expectedRunRevision: 0, executionId: 'execution' } },
  { path: 'close-tracking', body: { clientRequestId: 'close', expectedRunRevision: 0, acknowledgeUnresolved: true, reason: 'User close' } },
  { path: 'close-transfer', body: { clientRequestId: 'transfer', expectedRunRevision: 0, acknowledgeMissingOutputs: true, executionId: 'execution' } },
  { path: 'workers/control', body: { action: 'steer', taskIds: ['worker'], message: 'Continue' } },
] as const) test(`Durable ${route.path} cannot reach a legacy continuation or control path`, async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('guarded-run');
    const response = await f.request(`/runs/${receipt.runId}/${route.path}`, 'POST', route.body);
    const [status, code] = route.path === 'workers/control' ? [409, 'worker_control_unsupported'] : [410, 'runtime_unsupported'];
    assert.equal(response.status, status); assert.equal((await response.json()).code, code);
    assert.equal(f.inputs.length, 1); assert.deepEqual(f.stops, []); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('the Durable-only abort endpoint keeps rejecting legacy conversations', async () => {
  const f = await routingFixture();
  try {
    const legacy = f.legacy({ title: 'Legacy', runtime: 'legacy-0.85' });
    const response = await f.request(`/conversations/${legacy.conversationId}/abort`, 'POST', {});
    assert.equal(response.status, 410); assert.equal((await response.json()).code, 'runtime_unsupported');
    assert.deepEqual(f.stops, []); assert.equal(f.inputs.length, 0);
  } finally { await f.close(); }
});

test('a committed Durable scope answer returns its receipt after the authorized scope revision changes', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('scope-question');
    f.ports.runtimeStart.answer = async (context, durableId, input) => {
      const scope = f.service.getWorkingSet(f.actor, context.conversationId);
      f.service.updateWorkingSet(f.actor, context.conversationId, { expectedRevision: scope.revision, routingMode: 'auto', entries: [] });
      return f.runs.answer(context, durableId, input);
    };
    const body = { clientRequestId: 'scope-answer', inputRequestId: 'scope-question', inputRevision: 1,
      answers: [{ questionId: 'scope', kind: 'choice', optionId: 'accept' }] };
    const response = await f.request(`/runs/${receipt.runId}/inputs`, 'POST', body);
    assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
    assert.equal((await response.json()).runId, receipt.runId);
    const retry = await f.request(`/runs/${receipt.runId}/inputs`, 'POST', body);
    assert.equal(retry.status, 202); assert.equal(f.answers.length, 1);
    assert.equal(f.service.getWorkingSet(f.actor, f.conversation.conversationId).revision, 1); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('an unavailable Durable runtime fails closed for canvas input instead of creating a legacy run', async () => {
  const f = await routingFixture();
  try {
    Object.defineProperty(f.http.durable, 'ports', { value: undefined });
    const response = await f.request(`/task-areas/${f.area.areaId}/actions`, 'POST', f.action('unavailable'));
    assert.equal(response.status, 503); assert.equal((await response.json()).code, 'durable_unavailable');
    assert.equal(f.inputs.length, 0); assert.equal(f.service.store.all<RunRecord>('run').length, 0); f.assertDurableOnly();
  } finally { await f.close(); }
});

test('cancelled Durable tasks reject new blocking answers before invoking the question service', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('cancel-answer');
    const record = f.service.store.require<RunRecord>('run', receipt.runId);
    record.run.phase = 'terminal'; record.run.outcome = 'cancelled';
    record.run.inputRequest = { inputRequestId: 'pending', inputRevision: 1, runId: receipt.runId, createdAt: record.run.acceptedAt,
      status: 'open', blocking: true, questions: [{ questionId: 'verify', kind: 'choice', prompt: 'Continue?', required: true, options: [{ optionId: 'option-1', label: 'Continue' }] }] };
    f.service.store.put('run', receipt.runId, record);
    const response = await f.request(`/runs/${receipt.runId}/inputs`, 'POST', { clientRequestId: 'late', inputRequestId: 'pending', inputRevision: 1, answers: [{ questionId: 'verify', kind: 'choice', optionId: 'option-1' }] });
    assert.equal(response.status, 409); assert.equal((await response.json()).code, 'input_stale');
    assert.deepEqual(f.answers, []);
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.revision, record.run.revision);
  } finally { await f.close(); }
});

test('committed Durable deliveries project their files and summary once without suppressing native transcript entries', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('delivery');
    f.service.store.put('durable_task_run', '123', receipt.runId);
    const entry = { id: 321, kind: 'aimo.delivery', conversationId: 1, byTaskId: 123, data: { summary: 'Verified output', deliverables: [{ kind: 'file', artifactRef: { artifactId: 'output', version: 1 } }] } } as never;
    const events = f.runs.deliveryEvents(f.conversation.conversationId, entry, receipt.acceptedAt)!;
    assert.equal(events[0]!.type, 'message.completed');
    assert.deepEqual(f.service.store.require<RunRecord>('run', receipt.runId).run.deliverableRefs, [{ artifactId: 'output', version: 1 }]);
    const revision = f.service.store.require<RunRecord>('run', receipt.runId).run.revision;
    assert.deepEqual(f.runs.deliveryEvents(f.conversation.conversationId, entry, receipt.acceptedAt), events);
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.revision, revision);
    assert.equal(f.runs.deliveryEvents(f.conversation.conversationId, { kind: 'pi.user' } as never, receipt.acceptedAt), undefined);
    assert.deepEqual(f.runs.deliveryEvents('forked-conversation', entry, receipt.acceptedAt), []);
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.revision, revision);
  } finally { await f.close(); }
});

test('a delivered native document projects its read capture as the result card, listed once', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('document-delivery');
    f.service.store.put('durable_task_run', '124', receipt.runId);
    const preview = { artifactId: 'capture', version: 1 };
    const entry = { id: 322, kind: 'aimo.delivery', conversationId: 1, byTaskId: 124, data: { summary: 'Model saved', deliveryId: 'delivery', status: 'delivered',
      deliverables: [{ kind: 'rhino_document', targetRef: 'target:document' }, { kind: 'image', artifactRef: preview }],
      localDocuments: [{ targetRef: 'target:document', deviceId: 'device', documentId: 'document', path: 'D:\\model.3dm', receiptId: 'receipt:save:4', previewRef: preview }] } } as never;
    f.runs.deliveryEvents(f.conversation.conversationId, entry, receipt.acceptedAt);
    assert.deepEqual(f.service.store.require<RunRecord>('run', receipt.runId).run.deliverableRefs, [preview]);
  } finally { await f.close(); }
});

test('Durable sketch answers retain exact authorized evidence and reject another project before answering', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('mark-answer');
    const runtime = (f.runs as unknown as { runtime: { host: { artifacts: unknown } } }).runtime;
    // The host port delegates authorization; authorizeRunInput also enforces the exact project.
    runtime.host.artifacts = { async authorize() { return { ok: true, value: undefined }; } };
    const ref = f.service.artifacts.createManaged(f.project.projectId, receipt.runId, 'answer.png', Buffer.from([137, 80, 78, 71]), 'image', 'image/png');
    const body = { clientRequestId: 'mark', inputRequestId: 'question', inputRevision: 1, answers: [{ questionId: 'facade-name', kind: 'text', text: 'South facade', mark: { artifactRef: ref } }] };
    const response = await f.request(`/runs/${receipt.runId}/inputs`, 'POST', body);
    assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
    const answer = (f.answers[0] as { answers: { answer: string }[] }).answers[0]!;
    assert.deepEqual(JSON.parse(answer.answer), { schemaVersion: 'aimo/answer-mark/v1', text: 'South facade', mark: { artifactRef: ref, readPath: `/aimo/artifacts/${ref.artifactId}/${ref.version}/answer.png` } });
    assert.equal((await f.request(`/runs/${receipt.runId}/inputs`, 'POST', body)).status, 202); assert.equal(f.answers.length, 1);
    const foreign = f.service.createProject(f.actor, 'Other project');
    const other = f.service.artifacts.createManaged(foreign.projectId, receipt.runId, 'other.png', Buffer.from([137, 80, 78, 71]), 'image', 'image/png');
    const denied = await f.request(`/runs/${receipt.runId}/inputs`, 'POST', { ...body, clientRequestId: 'foreign-mark', answers: [{ ...body.answers[0], mark: { artifactRef: other } }] });
    assert.equal(denied.status, 403); assert.equal(f.answers.length, 1);
  } finally { await f.close(); }
});

test('stopping a Durable task closes its blocking question in the web projection and history cannot reopen it', async () => {
  const f = await routingFixture();
  try {
    const receipt = await f.submit('closed-question');
    const record = f.service.store.require<RunRecord>('run', receipt.runId);
    record.run.inputRequest = { inputRequestId: 'pending', inputRevision: 1, runId: receipt.runId, createdAt: record.run.acceptedAt,
      status: 'open', blocking: true, questions: [{ questionId: 'verify', kind: 'choice', prompt: 'Continue?', required: true, options: [{ optionId: 'option-1', label: 'Continue' }] }] };
    f.service.store.put('run', receipt.runId, record);
    f.runs.statusEvents(f.conversation.conversationId, { state: 'stopped', runningExecutions: 0, stopRevision: 1, revision: 1 }, kind => kind, receipt.acceptedAt);
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.inputRequest!.status, 'cancelled');
    const events = f.runs.questionEvents(f.conversation.conversationId, { requests: { pending: { requestId: 'pending', revision: 1, state: 'open', blocking: true, questions: [{ id: 'verify', kind: 'authorization', prompt: 'Continue?', options: ['Continue'] }] } } }, kind => kind, receipt.acceptedAt);
    assert.ok(events.every(event => event.type !== 'input.requested'));
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.inputRequest!.status, 'cancelled');
  } finally { await f.close(); }
});
