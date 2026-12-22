// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { ArtifactRef, Board, RunIntent, TargetAddress } from '@aimo/contracts';
import { canonicalJson } from '@aimo/contracts';
import type { HostContext, HostSnapshot } from '@aimo/host-api';
import { BACKGROUND_CONTEXT, Harness, MemoryStorage, createModels, createRegistry, fauxProvider, fauxAssistantMessage } from '../../../packages/durable-host/test/pi-support.js';
import { DurableRuns , digestView } from '../src/durable/runs.js';
import { HostArtifactService } from '../src/host/artifact-service.js';
import { SessionHostAuthority } from '../src/host/authorization.js';
import { serviceActor } from '../src/durable/snapshot-adapter.js';
import { bytesHash, CloudError, digest, fail } from '../src/store.js';
import { RUN_INPUT_MAX_IMAGES, RUN_INPUT_MAX_IMAGE_BYTES, userInputProjectionKey } from '../src/durable/run-inputs.js';
import { mapProjectionRun } from '../src/durable/projection-run-ids.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { fixture } from './durable-conversations-fixture.js';
import type { RunRecord } from '../src/records.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';

async function inputsFixture() {
  const f = await fixture();
  const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Image inputs', runtime: 'durable-1' });
  const context: HostContext = { tenant: f.project.projectId, projectId: f.project.projectId, principalId: f.actor.principalId, conversationId: conversation.conversationId };
  const authority = new SessionHostAuthority(f.service, f.service.auth, serviceActor, projectId => projectId);
  const artifacts = new HostArtifactService(f.service.artifacts, authority, serviceActor, f.service.store, () => undefined);
  const faux = fauxProvider({ models: [{ id: 'parent', input: ['text', 'image'] }] });
  const models = createModels(); models.setProvider(faux.provider);
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, { models, registry: createRegistry(), settings: { retry: { enabled: false }, compaction: { enabled: false } } }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: 'parent' } } });
  const snapshot: HostSnapshot = { document: { snapshotId: 'snapshot', contentHash: 'sha256:' + 'a'.repeat(64), schemaVersion: 1, catalogs: [], completeness: 'complete' },
    targets: [], operationIndex: [], pages: [], offlineDeviceIds: [], observedScopeRevision: 0 };
  let submitCalls = 0;
  let beforeSubmit: (() => void) | undefined;
  const submissions: { wait: (context: typeof BACKGROUND_CONTEXT) => Promise<unknown> }[] = [];
  const runtime = { harness, services: { authority }, host: { artifacts, snapshot: { read: async () => ({ ok: true, value: snapshot }) } },
    receipts: { async submit(_context: HostContext, input: Parameters<typeof root.submit>[0]) {
      submitCalls++; beforeSubmit?.();
      const submission = await root.submit(input, BACKGROUND_CONTEXT); submissions.push(submission); return submission;
    } } };
  const runs = new DurableRuns(f.service, runtime as never);
  const intent = (refs: ArtifactRef[] = [], requestId = 'input'): RunIntent => ({ clientRequestId: requestId, intent: '还原这个建筑.',
    boardId: f.project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: refs, selectionRefs: [], annotations: [] });
  async function upload(name: string, mediaType: string, bytes = Buffer.from([1, 2, 3]), projectId = f.project.projectId) {
    const ticket = f.service.artifacts.create(f.actor, projectId, { name, kind: mediaType.startsWith('image/') ? 'image' : 'file',
      mediaType, size: bytes.length, purpose: 'reference', parentRefs: [] });
    await f.service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as IncomingMessage);
    return f.service.artifacts.complete(f.actor, ticket.uploadId, { contentHash: bytesHash(bytes), size: bytes.length }).artifactRef;
  }
  return { ...f, context, faux, root, runs, storage, snapshot, artifacts, upload, intent,
    get submitCalls() { return submitCalls; }, beforeSubmit(hook: () => void) { beforeSubmit = hook; },
    start: (input: RunIntent) => runs.start(context, String(root.id), input),
    async settle() { await submissions.at(-1)!.wait(BACKGROUND_CONTEXT); },
    async close() { await harness.close(BACKGROUND_CONTEXT); await f.close(); } };
}

function inputBlock(content: unknown) {
  const text = typeof content === 'string' ? content : (content as { type: string; text: string }[]).filter(block => block.type === 'text').map(block => block.text).join('\n');
  return JSON.parse(text.slice(text.indexOf('\n{') + 1));
}

test('ten image refs with selections and an annotation reach one native user entry and the web projector', async () => {
  const f = await inputsFixture();
  try {
    const refs = await Promise.all(Array.from({ length: 10 }, (_, index) => f.upload(`reference-${index}.png`, 'image/png')));
    const input = f.intent(refs);
    input.selectionRefs = refs.map(ref => ({ artifactRef: ref, pageId: 'page', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, region: { x: 0, y: 0, width: 1, height: 1 } }));
    input.annotations = [{ annotationId: 'note', artifactRef: refs[0]!, pageId: 'page', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', color: '#ff0000', position: { x: 0.5, y: 0.5 }, text: 'Keep the stepped roof' }];
    const board = f.service.store.require<Board>('board', input.boardId);
    board.cards = refs.map((ref, index) => ({ cardId: `card-${index}`, artifactRef: ref, pageId: 'page', label: `View ${index}`, position: { x: 0, y: 0 }, width: 1, height: 1, rotation: 0 }));
    f.service.store.put('board', board.boardId, board);
    f.faux.setResponses([transcript => {
      const users = transcript.messages.filter(message => message.role === 'user'); assert.equal(users.length, 1);
      const content = users[0]!.content; assert.ok(Array.isArray(content));
      assert.equal(content.filter(block => block.type === 'image').length, Math.min(10, RUN_INPUT_MAX_IMAGES));
      const block = inputBlock(content); assert.equal(block.artifacts.length, 10); assert.equal(block.selectionRefs.length, 10);
      assert.equal(block.annotations[0].text, 'Keep the stepped roof'); assert.equal(block.artifacts[0].cards[0].label, 'View 0');
      assert.equal(block.artifacts[0].reference, `${refs[0]!.artifactId}@1`);
      return fauxAssistantMessage('I can see the reference photos.');
    }]);
    const receipt = await f.start(input); await f.settle();
    const entries = await f.storage.scanEntries({ conversationId: f.root.id }, 100, undefined, BACKGROUND_CONTEXT);
    const users = entries.items.filter(entry => entry.kind === 'pi.user'); assert.equal(users.length, 1);
    const { projectionFixture, conversationId } = await import('../../../packages/durable-host/test/durable-projector-fixture.js');
    const projection = projectionFixture();
    try {
      projection.entries.push({ ...users[0]!, conversationId: conversationId as never });
      projection.mapping.event = event => mapProjectionRun(f.service.store, f.context.conversationId, event);
      await projection.projector.wake(); await projection.projector.wake();
      const events = projection.store.replay(conversationId, 0).filter(event => event.type === 'message.completed');
      assert.equal(events.length, 1);
      assert.deepEqual((events[0]!.payload as { artifactRefs: ArtifactRef[] }).artifactRefs, refs);
      assert.equal((events[0]!.payload as { text: string }).text, input.intent);
      assert.equal(events[0]!.runId, receipt.runId);
    } finally { await projection.close(); }
    const stored = f.service.store.require<{ digest: string; submissionDigest: string; submission: { content: unknown } }>('durable_run_request', canonicalJson([f.context.conversationId, input.clientRequestId]));
    assert.equal(stored.digest, canonicalJson(input));
    assert.equal(stored.submissionDigest, bytesHash(Buffer.from(canonicalJson({ input, content: digestView(stored.submission.content) }))));
    assert.notEqual(stored.submissionDigest, bytesHash(Buffer.from(canonicalJson(input))));
    assert.deepEqual(f.service.store.require<RunRecord>('run', receipt.runId).run.frozenInputRefs, refs);
  } finally { await f.close(); }
});

test('image count and byte limits list omitted inputs without sending their bytes; PDF is listed with its read path', async () => {
  const f = await inputsFixture();
  try {
    const refs = await Promise.all(Array.from({ length: RUN_INPUT_MAX_IMAGES + 2 }, (_, index) => f.upload(`image-${index}.jpg`, 'image/jpeg')));
    const large = await f.upload('large.png', 'image/png', Buffer.alloc(RUN_INPUT_MAX_IMAGE_BYTES + 1));
    const pdf = await f.upload('brief.pdf', 'application/pdf', Buffer.from('pdf bytes must not be inlined'));
    f.faux.setResponses([transcript => {
      const content = transcript.messages.find(message => message.role === 'user')!.content;
      assert.ok(Array.isArray(content)); assert.equal(content.filter(block => block.type === 'image').length, RUN_INPUT_MAX_IMAGES);
      const block = inputBlock(content); assert.equal(block.artifacts.length, refs.length + 2);
      assert.equal(block.artifacts[0].image.reason, 'image_byte_limit');
      assert.equal(block.artifacts.at(-2).image.reason, 'image_count_limit');
      assert.equal(block.artifacts.at(-1).readPath, `/aimo/artifacts/${pdf.artifactId}/1/brief.pdf`);
      assert.equal(block.artifacts.at(-1).mediaType, 'application/pdf');
      assert.ok(!JSON.stringify(content).includes('pdf bytes must not be inlined'));
      return fauxAssistantMessage('References received.');
    }]);
    await f.start(f.intent([large, ...refs, pdf])); await f.settle();
  } finally { await f.close(); }
});

test('selection, annotation and model-view refs cannot bypass L0 artifact authorization', async () => {
  const f = await inputsFixture();
  try {
    const other = f.service.createProject(f.actor, 'Other project');
    const foreign = await f.upload('foreign.png', 'image/png', Buffer.from([1]), other.projectId);
    for (const source of ['input', 'selection', 'annotation', 'view'] as const) {
      const input = f.intent([], source);
      if (source === 'input') input.inputArtifactRefs = [foreign];
      if (source === 'selection') input.selectionRefs = [{ artifactRef: foreign, pageId: 'page', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, region: { x: 0, y: 0, width: 1, height: 1 } }];
      if (source === 'annotation') input.annotations = [{ annotationId: 'note', artifactRef: foreign, pageId: 'page', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', color: '#ff0000', position: { x: 0, y: 0 }, text: 'Foreign' }];
      if (source === 'view') input.modelViews = [{ artifactRef: foreign, meaning: 'visual_reference', camera: { position: [1, 1, 1], target: [0, 0, 0], up: [0, 0, 1], fov: 45, near: 0.1, far: 100 } }];
      await assert.rejects(f.start(input), (error: unknown) => error instanceof CloudError && error.status === 403);
    }
    assert.equal(f.submitCalls, 0); assert.equal(f.faux.state.callCount, 0); assert.equal(f.service.store.all('run').length, 0);
  } finally { await f.close(); }
});

test('idempotent resubmission reuses frozen inputs after acknowledgement failure and canvas changes', async () => {
  const f = await inputsFixture();
  try {
    const ref = await f.upload('reference.png', 'image/png'); const input = f.intent([ref]);
    const put = f.service.store.put.bind(f.service.store);
    f.service.store.put = (bucket, key, value) => {
      if (bucket === 'durable_run_request' && (value as { submitted?: boolean }).submitted) throw new Error('Acknowledgement failure');
      put(bucket, key, value);
    };
    f.faux.setResponses([fauxAssistantMessage('Received once.')]);
    await assert.rejects(f.start(input), /Acknowledgement failure/); await f.settle();
    f.service.store.put = put;
    const board = f.service.store.require<Board>('board', input.boardId); board.revision++; f.service.store.put('board', board.boardId, board);
    const first = await f.start(input); await f.settle(); const second = await f.start(input);
    assert.equal(first.runId, second.runId); assert.equal(f.faux.state.callCount, 1);
    assert.equal((await f.storage.scanEntries({ conversationId: f.root.id }, 100, undefined, BACKGROUND_CONTEXT)).items.filter(entry => entry.kind === 'pi.user').length, 1);
    await assert.rejects(f.start({ ...input, annotations: [{ annotationId: 'new', artifactRef: ref, pageId: 'page', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', color: '#ff0000', position: { x: 0, y: 0 }, text: 'changed' }] }), /different content/);
    const record = f.service.store.require<{ submission: { text: string } }>('durable_run_request', canonicalJson([f.context.conversationId, input.clientRequestId]));
    assert.ok(f.service.store.get('durable_user_input', userInputProjectionKey(f.context.conversationId, record.submission.text)));
  } finally { await f.close(); }
});

test('selected targets and registered device files resolve only against the committed snapshot', async () => {
  const f = await inputsFixture();
  try {
    const target: TargetAddress = { kind: 'router_local', deviceId: 'device' };
    f.service.auth.useDevice = () => {};
    const fileRef = { deviceId: 'device', fileId: 'file', version: 1, contentHash: 'sha256:' + 'a'.repeat(64), size: 3 };
    f.service.store.put('device_file', 'device:file:1', { principalId: f.context.principalId, projectId: f.context.projectId, fileRef });
    f.service.store.put('local_transfer', 'file', { grant: { name: 'reference.3dm', mediaType: 'model/3dm' } });
    const incarnation = targetIncarnation(target), targetRef = targetReference('device', incarnation);
    f.snapshot.targets.push({ targetRef, incarnation, generation: 0, deviceId: 'device', host: 'router', documentId: 'router', displayName: 'Router', profileKey: 'router' });
    f.faux.setResponses([transcript => {
      const block = inputBlock(transcript.messages.find(message => message.role === 'user')!.content);
      assert.equal(block.selectedTarget.targetRef, targetRef); assert.equal(block.deviceFiles[0].targetRef, targetRef);
      assert.equal(block.deviceFiles[0].name, 'reference.3dm'); assert.equal(block.deviceFiles[1].status, 'unresolved');
      return fauxAssistantMessage('Resolved.');
    }]);
    await f.start({ ...f.intent(), selectedTarget: target, deviceInputLeaseId: 'lease', inputDeviceFileRefs: [fileRef, { ...fileRef, fileId: 'missing' }] }); await f.settle();
    f.snapshot.targets.length = 0;
    f.faux.setResponses([transcript => {
      const block = inputBlock(transcript.messages.filter(message => message.role === 'user').at(-1)!.content);
      assert.equal(block.selectedTarget.status, 'unresolved'); assert.equal(block.deviceFiles[0].status, 'unresolved');
      assert.match(block.deviceFiles[0].reason, /committed snapshot/); return fauxAssistantMessage('Refresh needed.');
    }]);
    await f.start({ ...f.intent([], 'unresolved'), selectedTarget: target, deviceInputLeaseId: 'lease', inputDeviceFileRefs: [fileRef] }); await f.settle();
  } finally { await f.close(); }
});

test('input cards freeze server relation context and authorize their artifact refs without inlining text', async () => {
  const f = await inputsFixture();
  try {
    const ref = await f.upload('brief.txt', 'text/plain', Buffer.from('Brief content is read through the tool.'));
    const graph = new DesignResourceGraph(f.service.store, (actor, projectId) => { f.service.project(actor, projectId); }, f.service.artifacts);
    const card = graph.create(f.actor, f.project.projectId, 'artifact', 'Building brief', 'brief-card', ref);
    const neighbour = graph.create(f.actor, f.project.projectId, 'external', 'Roof constraint', 'roof-card');
    f.service.store.put('design_graph_relation', 'reference-link', { relationId: 'reference-link', projectId: f.project.projectId,
      kind: 'references', sourceResourceId: card.resourceId, targetResourceId: neighbour.resourceId, owner: 'user', revision: 0,
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), purpose: 'constraint', provenance: 'user', note: 'Keep the roof silhouette' });
    const input = { ...f.intent(), inputResourceIds: [card.resourceId] };
    f.faux.setResponses([transcript => {
      const content = transcript.messages.find(message => message.role === 'user')!.content;
      const block = inputBlock(content);
      assert.deepEqual(block.artifacts.map((artifact: { artifactRef: ArtifactRef }) => artifact.artifactRef), [ref]);
      assert.equal(block.resources[0].title, 'Building brief'); assert.equal(block.relationContext.links[0].note, 'Keep the roof silhouette');
      assert.equal(block.relationContext.links[0].target.title, 'Roof constraint');
      assert.ok(!JSON.stringify(content).includes('Brief content is read through the tool.'));
      return fauxAssistantMessage('Brief reference received.');
    }]);
    const receipt = await f.start(input); await f.settle();
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.frozenInput.relationContext?.links[0]?.note, 'Keep the roof silhouette');
    await assert.rejects(f.start({ ...f.intent([], 'forged'), relationContext: { schemaVersion: 'aimo/relation-context/v1', inputResourceIds: [], links: [], totalLinks: 0, truncated: false } }), /computed by the server/);
  } finally { await f.close(); }
});

test('submission digests reference image bytes by hash so large attachments stay within canonical JSON limits', () => {
  const data = Buffer.alloc(3 * 1024 * 1024, 7).toString('base64');
  const view = digestView([{ type: 'text', text: 'x' }, { type: 'image', mimeType: 'image/png', data }]) as Array<Record<string, unknown>>;
  assert.equal(view[1]!.sha256, bytesHash(Buffer.from(data, 'base64')));
  assert.equal('data' in view[1]!, false);
  assert.doesNotThrow(() => canonicalJson(view));
});

test('terminal Durable outcomes respect the published run semantics', async () => {
  const { terminalOutcome } = await import('../src/durable/runs.js');
  const base = { executionSummaries: [], cancelSummary: { modelStopped: true, executions: [] } } as never;
  const incomplete = { executionSummaries: [{ outcome: 'succeeded', resultCompleteness: 'incomplete' }], cancelSummary: { modelStopped: true, executions: [] } } as never;
  const unknown = { executionSummaries: [{ outcome: 'unknown', resultCompleteness: 'pending' }], cancelSummary: { modelStopped: true, executions: [] } } as never;
  assert.equal(terminalOutcome(base, { state: 'idle' } as never), 'succeeded');
  assert.equal(terminalOutcome(incomplete, { state: 'idle' } as never), 'blocked');
  assert.equal(terminalOutcome(unknown, { state: 'stopped' } as never), 'abandoned');
  assert.equal(terminalOutcome(base, { state: 'stopped' } as never), 'cancelled');
  assert.equal(terminalOutcome(base, { state: 'idle', error: { code: 'x', message: 'y' } } as never), 'failed');
});

test('normalized blocked runs carry a contract-valid blocker', async () => {
  const { normalizeTerminalRun } = await import('../src/durable/runs.js');
  const { assertContract } = await import('@aimo/contracts');
  const run = normalizeTerminalRun({ phase: 'terminal', outcome: 'succeeded', executionSummaries: [{ outcome: 'succeeded', resultCompleteness: 'incomplete' }], cancelSummary: { modelStopped: true, executions: [] } } as never) as { outcome: string; blockers: unknown[] };
  assert.equal(run.outcome, 'blocked');
  assert.equal(run.blockers.length, 1);
  assert.doesNotThrow(() => assertContract('RunBlocker', run.blockers[0]));
});

test('v2 selection-only capture freezes the record and objectRefs without requesting an image', async () => {
  const f = await inputsFixture();
  try {
    const { readFileSync } = await import('node:fs');
    const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-no-image.json', import.meta.url), 'utf8'));
    const ref = f.service.artifacts.createManaged(f.project.projectId, undefined, 'selection.json', JSON.stringify(record), 'json', 'application/vnd.aimo.view-capture+json', [], f.actor.principalId);
    const input = f.intent([ref]);
    input.annotations = [{ annotationId: 'selected', artifactRef: ref, pageId: 'page', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', color: '#ff0000', position: { x: 0.5, y: 0.5 }, text: 'These', objectRefs: record.selection.objects.map((object: { id: string }) => ({ id: object.id })) }];
    f.faux.setResponses([transcript => {
      const user = transcript.messages.find(message => message.role === 'user')!;
      const input = inputBlock(user.content);
      assert.deepEqual(input.viewCaptures, [record]); assert.equal(input.artifacts.length, 1);
      assert.equal(input.annotations[0].objectRefs.length, record.selection.objects.length);
      assert.equal(Array.isArray(user.content) && user.content.some(block => block.type === 'image'), false);
      return fauxAssistantMessage('Selected objects received.');
    }]);
    const receipt = await f.start(input); await f.settle();
    const saved = f.service.store.require<RunRecord>('run', receipt.runId);
    assert.deepEqual(saved.run.frozenInput.annotations[0]!.objectRefs, input.annotations[0]!.objectRefs);
    assert.deepEqual(saved.run.frozenInputRefs, [ref]);
  } finally { await f.close(); }
});

test('Connector execution scope is validated before run admission and reaches the native parent prompt',async()=>{
  const f=await inputsFixture();
  const {localAgents}=await import('../src/local-agent/service.js');
  const local=localAgents(f.service);
  f.service.store.put('device','local-device',{device:{deviceId:'local-device',ownerPrincipalId:'owner',displayName:'Local',connectionState:'online',connectorVersion:'1',observedAt:null}});
  f.service.store.put('project_folders',digest(['owner',f.project.projectId]),{principalId:'owner',projectId:f.project.projectId,revision:1,defaultWorkspaceId:'workspace',folders:[{principalId:'owner',projectId:f.project.projectId,deviceId:'local-device',workspaceId:'workspace',grantRevision:1,readOnly:false,label:'Local folder',enabled:true,availability:'available',authorizationId:'confirmed-fixture',state:'authorized'}]});
  f.service.devices.supportsLocalAgent=()=>true;
  let revision=2;
  f.service.devices.agentCommand=async(_device,command)=>({requestId:command.requestId,inventory:{deviceId:'local-device',runtime:{available:true,sandbox:'docker',protocolVersion:2,mode:'tool-executor',piVersion:'1.3.0'},workspaces:[{deviceId:'local-device',workspaceId:'workspace',label:'Local folder',revision,readOnly:false,enabled:true,availability:'available'}],servers:[]}});
  const input={...f.intent(),executionContext:{location:'connector' as const,deviceId:'local-device',workspaceId:'workspace',grantRevision:1,mcpServerIds:[]}};
  try{
    await assert.rejects(f.start(input),/unavailable/);assert.equal(f.submitCalls,0);
    revision=1;f.faux.setResponses([fauxAssistantMessage('delegating')]);
    const receipt=await f.start(input);await f.settle();
    const record=f.service.store.require<RunRecord>('run',receipt.runId);
    assert.deepEqual(record.run.frozenInput.executionContext,input.executionContext);
    const submitted=f.service.store.all<{submission?:{text:string}}>('durable_run_request')[0]!.submission!;
    assert.match(submitted.text,/aimo_local_agent action=start/);
    assert.match(submitted.text,/Conversation, reasoning, tool selection and every provider call remain exclusively in this cloud Durable/);
    assert.match(submitted.text,/\{kind:read\|write\|edit\|bash\|mcp_list\|mcp_call,arguments,serverId\?\}/);
  }finally{await f.close();}
});

test('the parent prompt offers only the runtime operations the grant permits',async()=>{
  for(const [runtime,readOnly,expected] of [
    [{available:true,sandbox:'srt-windows',protocolVersion:2,mode:'tool-executor',piVersion:'1.4.0',operations:['read','write','powershell','mcp_list']},true,/\{kind:read\|mcp_list,arguments,serverId\?\}/],
    [{available:false,sandbox:'srt-windows',protocolVersion:2,mode:'tool-executor',reason:'sandbox_not_installed'},false,/Local tools in the selected Connector workspace are unavailable for this run \(sandbox_not_installed\)/],
  ] as const){
    const f=await inputsFixture();
    f.service.store.put('device','local-device',{device:{deviceId:'local-device',ownerPrincipalId:'owner',displayName:'Local',connectionState:'online',connectorVersion:'1',observedAt:null}});
    f.service.store.put('project_folders',digest(['owner',f.project.projectId]),{principalId:'owner',projectId:f.project.projectId,revision:1,defaultWorkspaceId:'workspace',folders:[{principalId:'owner',projectId:f.project.projectId,deviceId:'local-device',workspaceId:'workspace',grantRevision:1,readOnly,label:'Local folder',enabled:true,availability:'available',authorizationId:'confirmed-fixture',state:'authorized'}]});
    f.service.devices.supportsLocalAgent=()=>true;
    f.service.devices.agentCommand=async(_device,command)=>({requestId:command.requestId,inventory:{deviceId:'local-device',runtime:{...runtime,operations:'operations' in runtime?[...runtime.operations]:undefined},workspaces:[{deviceId:'local-device',workspaceId:'workspace',label:'Local folder',revision:1,readOnly,enabled:true,availability:'available'}],servers:[]}});
    try{
      f.faux.setResponses([fauxAssistantMessage('ok')]);
      await f.start({...f.intent(),executionContext:{location:'connector' as const,deviceId:'local-device',workspaceId:'workspace',grantRevision:1,mcpServerIds:[]}});await f.settle();
      const submitted=f.service.store.all<{submission?:{text:string}}>('durable_run_request')[0]!.submission!;
      assert.match(submitted.text,expected);
      if(!runtime.available)assert.doesNotMatch(submitted.text,/aimo_local_agent action=start/);
    }finally{await f.close();}
  }
});

test('delivery policy includes preparation time and is unchanged by replay', async () => {
  const f = await inputsFixture();
  try {
    const ref = await f.upload('policy.png', 'image/png');
    const input = { ...f.intent([ref], 'policy'), deliveryProfile: 'short' as const };
    const original = f.artifacts.authorize.bind(f.artifacts);
    let release!: () => void, entered!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    let observedAt = 0;
    f.artifacts.authorize = async (...args) => { observedAt ||= Date.now(); entered(); await paused; return original(...args); };
    f.faux.setResponses([fauxAssistantMessage('Done')]);
    const pending = f.start(input); await started; release();
    const receipt = await pending; await f.settle();
    const first = f.service.store.require<RunRecord>('run', receipt.runId).run;
    assert.equal(first.deliveryPolicy!.profile, 'short');
    assert.ok(Date.parse(first.deliveryPolicy!.admittedAt) <= observedAt);
    assert.equal(Date.parse(first.deliveryPolicy!.deadlineAt) - Date.parse(first.acceptedAt), 600_000);
    await f.start(input);
    assert.deepEqual(f.service.store.require<RunRecord>('run', receipt.runId).run.deliveryPolicy, first.deliveryPolicy);
    await assert.rejects(f.start({ ...input, deliveryProfile: 'long' }), /different content/);
  } finally { await f.close(); }
});

test('a task without a scope adopts the default folder; explicit cloud and an unusable default stay in the cloud',async()=>{
  const defaultContext={location:'connector' as const,deviceId:'local-device',workspaceId:'workspace',grantRevision:1,mcpServerIds:[]};
  for(const [connected,executionContext,expected] of [
    [true,undefined,defaultContext],
    [true,{location:'cloud' as const,mcpServerIds:[]},{location:'cloud',mcpServerIds:[]}],
    [false,undefined,undefined],
    ['timeout',undefined,undefined],
  ] as const){
    const f=await inputsFixture();
    f.service.store.put('device','local-device',{device:{deviceId:'local-device',ownerPrincipalId:'owner',displayName:'Local',connectionState:'online',connectorVersion:'1',observedAt:null}});
    f.service.store.put('project_folders',digest(['owner',f.project.projectId]),{principalId:'owner',projectId:f.project.projectId,revision:1,defaultWorkspaceId:'workspace',folders:[{principalId:'owner',projectId:f.project.projectId,deviceId:'local-device',workspaceId:'workspace',grantRevision:1,readOnly:false,label:'Local folder',enabled:true,availability:'available',authorizationId:'confirmed-fixture',state:'authorized'}]});
    f.service.devices.supportsLocalAgent=()=>connected!==false;
    f.service.devices.agentCommand=async(_device,command)=>connected==='timeout'?fail(504,'local_agent_timeout','transport','Connector did not answer.'):({requestId:command.requestId,inventory:{deviceId:'local-device',runtime:{available:true,sandbox:'srt-windows',protocolVersion:2,mode:'tool-executor',piVersion:'1.4.0',operations:['read','write','edit','powershell']},workspaces:[{deviceId:'local-device',workspaceId:'workspace',label:'Local folder',revision:1,readOnly:false,enabled:true,availability:'available'}],servers:[]}});
    try{
      f.faux.setResponses([fauxAssistantMessage('ok')]);
      const receipt=await f.start({...f.intent(),...(executionContext?{executionContext}:{})});await f.settle();
      assert.deepEqual(f.service.store.require<RunRecord>('run',receipt.runId).run.frozenInput.executionContext,expected);
      const submitted=f.service.store.all<{submission?:{text:string}}>('durable_run_request')[0]!.submission!;
      if(expected?.location==='connector')assert.match(submitted.text,/\{kind:read\|write\|edit\|powershell,arguments,serverId\?\}/);
      else assert.doesNotMatch(submitted.text,/aimo_local_agent/);
    }finally{await f.close();}
  }
});
