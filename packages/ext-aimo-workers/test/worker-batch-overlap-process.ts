// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Harness, configure, createRegistry, defineExtension, type ConversationId, type JsonObject } from '@earendil-works/pi-durable';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import { NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createWorkerBatchTasks, defaultLimits, IdentityDoc, Reservations, StatusDoc, WorkerBatchJournal, workerBatchContractContent,
  type WorkerBatchJobInput, type WorkerBatchPorts } from '../src/index.js';

const [directory, mode] = process.argv.slice(2);
if (!directory || !mode) throw new Error('local fixture directory/mode required');
const trace = (line: string) => appendFileSync(join(directory, 'trace.txt'), line + '\n');
const json = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value));
const hashContract = (content: string) => 'sha256:' + createHash('sha256').update(content).digest('hex');
const database = new DatabaseSync(join(directory, 'durable.sqlite'));
database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
const storage = await SqliteStorage.open(new NodeSqliteDatabase(database));
const models = createModels(), faux = fauxProvider(); models.setProvider(faux.provider);
const model = { role: 'workerFast' as const, provider: faux.provider.id, id: faux.getModel().id, configRevision: 'frozen', model: { provider: faux.provider.id, modelId: faux.getModel().id } };
let sdkCalls = 0, harness!: Harness;
faux.setResponses(Array.from({ length: 8 }, () => async (transcript: any) => {
  const id = JSON.parse(transcript.messages[0].content).id;
  sdkCalls++; trace('model:' + id);
  if (mode === 'started') { if (sdkCalls === 2) process.exit(71); await new Promise<void>(() => {}); }
  return fauxAssistantMessage('draft');
}));
const deliveryPath = join(directory, 'delivery.json');
const ports: WorkerBatchPorts = { hashContract, limits: { ...defaultLimits, concurrent: 2, perRun: 2, perPrincipal: 2, perProvider: 2 },
  journalCommit: work => harness.commit(work, context), active: async () => mode !== 'recover-delivery', completed: async () => existsSync(deliveryPath),
  async generate(input, signal) {
    const answer = await models.completeSimple(faux.getModel(), { messages: [{ role: 'user', content: JSON.stringify({ id: input.id }), timestamp: Date.now() }] }, { signal, maxRetries: 0 });
    return { raw: json(answer), text: 'draft', usage: json(answer.usage), physicallySettled: true };
  },
  async validate() {
    if (mode === 'response') {
      // Both real replies must be journaled before process exit, independently of
      // task execution order; no MemoryStorage pause is called crash acceptance.
      for (;;) {
        const conversations = (await storage.scanConversations({}, 20, undefined, context)).items;
        let receipts = 0;
        for (const conversation of conversations) if ((await harness.snapshot(WorkerBatchJournal, conversation.id, context))?.receipt) receipts++;
        if (receipts === 2) process.exit(72);
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    }
    return { valid: true };
  },
  async publish(input, _checked, receipt) {
    const path = join(directory, input.id + '.json');
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
    const output = { batchId: input.id, modelReceipt: receipt };
    writeFileSync(path, JSON.stringify(output), { flag: 'wx' }); trace('published:' + input.id);
    if (mode === 'publication' && existsSync(join(directory, 'batch-0.json')) && existsSync(join(directory, 'batch-1.json'))) process.exit(73);
    return output;
  },
  async complete(_input, outputs) {
    if (!existsSync(deliveryPath)) { writeFileSync(deliveryPath, JSON.stringify(outputs), { flag: 'wx' }); trace('delivered'); }
    if (mode === 'delivery') process.exit(74);
  },
};
const tasks = createWorkerBatchTasks(ports), registry = createRegistry();
registry.install(defineExtension({ name: 'overlap-crash', tasks: [tasks.batch, tasks.job] }));
harness = await Harness.open(storage, { models, registry, settings: { model: model.model } }, context);
let parentId: number;
const parentPath = join(directory, 'parent.json');
if (existsSync(parentPath)) parentId = JSON.parse(readFileSync(parentPath, 'utf8')).id;
else {
  const parent = await harness.createConversation({ ownership: { kind: 'ownerless' }, init: async (tx, id) => {
    Object.assign(await tx.doc(IdentityDoc, id), { tenant: 't', principalId: 'u', projectId: 'p', conversationId: 'parent' });
    await tx.doc(StatusDoc, id); await configure(tx, id, { extensions: registry.snapshot().installed() });
  } }, context);
  parentId = Number(parent.id); writeFileSync(parentPath, JSON.stringify({ id: parentId }), { flag: 'wx' });
  const input: WorkerBatchJobInput = { identity: { tenant: 't', principalId: 'u', projectId: 'p', conversationId: 'parent' }, run: 'run', requestId: 'request',
    model, stopRevision: 0, deadline: Date.now() + 120000, dispatch: 'bounded-overlap',
    batches: Array.from({ length: mode === 'started' ? 3 : 2 }, (_, index) => {
      const spec = { id: 'batch-' + index, purpose: 'Independent draft', stageIds: ['anchor-' + index], payload: { requirement: 'At least 3 rooms' } };
      return { ...spec, contractHash: hashContract(workerBatchContractContent(spec)) };
    }) };
  const handle = await harness.conversation(parent.id, context);
  await handle!.commit(tx => tx.createTask(tasks.job, input, { ownership: { kind: 'conversation' } }), context);
}
harness.resume(); await (await harness.conversation(parentId as ConversationId, context))!.waitForIdle(context);
const jobs = (await storage.scanTasks({ kind: 'aimo.worker_batch_job' }, 10, undefined, context)).items;
const children = (await storage.scanTasks({ kind: 'aimo.worker_batch' }, 10, undefined, context)).items;
const reservations = (await harness.snapshot(Reservations, context))!.entries;
let entries = 0;
for (const conversation of (await storage.scanConversations({}, 20, undefined, context)).items) entries += (await storage.scanEntries({ conversationId: conversation.id }, 20, undefined, context)).items.filter(entry => entry.kind === 'aimo.worker_batch_model').length;
writeFileSync(join(directory, 'recovered.json'), JSON.stringify({ sdkCalls, entries, reservations, childCount: children.length,
  outcome: jobs[0]!.state.status === 'terminal' ? jobs[0]!.state.outcome.status : 'pending', outputs: existsSync(deliveryPath) ? JSON.parse(readFileSync(deliveryPath, 'utf8')) : [] }), { flag: 'wx' });
await harness.close(context); await storage.close();
