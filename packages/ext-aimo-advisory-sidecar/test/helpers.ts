// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, Harness, MemoryStorage, type JsonObject, type ToolExecutionApi } from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createAimoCore, IdentityDoc, aimoDocuments } from '../../ext-aimo-core/src/index.js';
import { fakeHost } from '../../ext-aimo-core/test/helpers.js';
import { AdvisoryDoc, AdvisoryRolesDoc, ReviewObligationsDoc, ReviewPlanDoc, createExtension, type ReviewObligation, type AdvisoryItem } from '../src/index.js';

export const ctx = BACKGROUND_CONTEXT;
export const evidence = { artifactId: 'preview', version: 1 };
export const basis = { evidenceIds: ['preview@1'], planRevision: 0, targetRef: 'target', targetIncarnation: 'incarnation', producingExecution: 'execution' };
export function obligation(): ReviewObligation {
  return { obligationId: 'appearance', required: true, basis: structuredClone(basis), evidence: [evidence], criteria: ['Matches brief'], requestId: 'request:review', status: 'done',
    verdict: { requestId: 'request:review', basis: structuredClone(basis), option: 'pass', confidence: 0.95, at: new Date().toISOString() }, waiver: null };
}
export function item(): AdvisoryItem {
  return { requestId: 'request:review', gate: 'visual_review', role: 'visualReview', model: { role: 'visualReview', provider: 'review-faux', id: 'reviewer', configRevision: 'config:1' },
    basis: structuredClone(basis), state: {}, options: ['pass', 'fail', 'unknown'], fallback: 'unknown', threshold: 0.85, timeoutMs: 20,
    evidence: [evidence], criteria: ['Matches brief'], required: true, obligationId: 'appearance', status: 'done', taskId: null,
    trace: { gate: 'visual_review', inputDigest: 'sha256:' + '0'.repeat(64), option: 'pass', confidence: 0.95, latencyMs: 1, fallback: false, at: new Date().toISOString() } };
}
export async function runtime(selected = true) {
  const host = fakeHost();
  let deliveries = 0;
  let incarnation = 'incarnation';
  host.executions.get = async (_context, id) => ({ ok: true, value: { executionId: id, incarnation, targetRef: 'target', identityKey: 'key', commandDigest: 'digest', linkState: 'linked', progress: { stage: 'succeeded', elapsedMs: 1, lastObservedAt: '', uiThread: 'idle' },
    receipt: { receiptId: 'receipt', outcome: 'succeeded', artifacts: [evidence], report: {} } } });
  host.snapshot.read = async () => ({ ok: true, value: { targets: [{ targetRef: 'target', incarnation, generation: 1, deviceId: 'device', host: 'host', documentId: 'document', displayName: 'Target', profileKey: 'profile' }],
    document: { snapshotId: 'snapshot', contentHash: 'hash', schemaVersion: 1, catalogs: [], completeness: 'complete' }, operationIndex: [], pages: [], offlineDeviceIds: [], observedScopeRevision: 0 } });
  host.artifacts.authorize = async () => ({ ok: true, value: undefined });
  host.artifacts.read = async () => ({ ok: true, value: { artifactRef: evidence, content: [{ type: 'image', data: 'AQ==', mimeType: 'image/png' }] } });
  host.delivery.complete = async (_context, _args, commit) => {
    const delivery = { deliveryId: 'delivery-' + ++deliveries, status: 'delivered' as const };
    await commit(delivery); return { ok: true, value: delivery };
  };
  const env = { id: 'conversation', cwd: '/project', createDir: async () => ({ ok: true, value: undefined }), writeFile: async () => ({ ok: true, value: undefined }), cleanup: async () => {} } as unknown as NonNullable<ToolExecutionApi['env']>;
  const core = createAimoCore(host, { codingTools: CodingTools.tools! });
  const extension = createExtension(host);
  const registry = createRegistry(); registry.install(CodingTools); registry.install(core); registry.install(extension);
  const parent = fauxProvider({ provider: 'parent-faux', models: [{ id: 'parent' }] });
  const reviewer = fauxProvider({ provider: 'review-faux', models: [{ id: 'reviewer', input: ['text', 'image'] }] });
  const models = createModels(); models.setProvider(parent.provider); models.setProvider(reviewer.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => env, settings: { compaction: { enabled: false }, retry: { enabled: false } } }, ctx);
  const root = await harness.root(ctx, { agent: { extensions: [CodingTools, core, ...(selected ? [extension] : [])], model: { provider: parent.provider.id, modelId: 'parent' } }, init: async (tx, id) => {
    Object.assign(await tx.doc(IdentityDoc, id), { tenant: 'tenant', principalId: 'principal', projectId: 'project', conversationId: 'conversation' });
    const roles = await tx.doc(AdvisoryRolesDoc, id);
    for (const role of ['classifier', 'visualReview']) roles.roles[role] = { role, provider: reviewer.provider.id, id: 'reviewer', configRevision: 'config:1' };
    (await tx.doc(aimoDocuments['aimo.status'], id)).state = 'answering';
  } });
  let ordinal = 0;
  return { host, core, extension, registry, root, harness, parent, reviewer, models, get deliveries() { return deliveries; }, replaceTarget() { incarnation = 'replaced'; },
    async seed(value = obligation(), advice = item()) {
      await root.commit(async tx => { (await tx.doc(ReviewObligationsDoc, root.id)).obligations[value.obligationId] = value;
        (await tx.doc(AdvisoryDoc, root.id)).items[advice.requestId] = advice;
        (await tx.doc(ReviewPlanDoc, root.id)).revision = 0; }, ctx);
    },
    async call(name: string, args: JsonObject) {
      const callId = `call-${++ordinal}`;
      await root.commit(async tx => { (await tx.doc(aimoDocuments['aimo.status'], root.id)).state = 'answering'; }, ctx);
      parent.setResponses([fauxAssistantMessage(fauxToolCall(name, args, { id: callId }), { stopReason: 'toolUse' }), fauxAssistantMessage('done')]);
      const submission = await root.submit({ type: 'input', content: 'Perform call' }, ctx);
      assert.equal((await submission.wait(ctx)).status, 'done');
      const message = (await root.context(ctx)).messages.find(message => message.role === 'toolResult' && message.toolCallId === callId);
      assert.ok(message?.role === 'toolResult'); return message;
    }, close: () => harness.close(ctx),
  };
}
export async function settled(f: Awaited<ReturnType<typeof runtime>>, requestId: string) {
  for (let i = 0; i < 150; i++) {
    const item = (await f.harness.snapshot(AdvisoryDoc, f.root.id, ctx))?.items[requestId];
    if (item?.trace) return item;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Review did not settle');
}
