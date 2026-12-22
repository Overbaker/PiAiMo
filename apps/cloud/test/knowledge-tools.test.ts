// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiMoSessionService } from '../src/sessions.js';
import { ProjectKnowledge } from '../src/knowledge/service.js';
import { KnowledgeProcessError } from '../src/knowledge/process.js';
import { id } from '../src/store.js';
import type { RunRecord } from '../src/records.js';
import { account, actor, eventually, ManagedPiFactory, newTask } from './support/round2.js';

const options = { python: 'fixture-python', database: 'fixture.db', cache: 'fixture-cache', model: 'fixture-model', revision: 'fixture-revision', dimension: 3 };
const text = (result: any): string => result.content[0].text;
const code = (result: any): string | undefined => result.details?.aimoErrorCode;

test('aimo_knowledge enforces publication policy and keeps optional index failure outside design outcome', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-tools-'));
  let finishDesign!: () => void;
  const designGate = new Promise<void>(resolve => { finishDesign = resolve; });
  const factory = new ManagedPiFactory(async (_manager, callbacks) => { await designGate; await callbacks.complete('Verified design outcome.', []); });
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:1', accounts: [account], piFactory: factory });
  let knowledge: ProjectKnowledge | undefined; let withoutPolicy: ProjectKnowledge | undefined;
  try {
    const task = newTask(service); const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    await eventually(() => service.getRun(actor, receipt.runId).modelState === 'running', 'design run did not start');
    const record = () => service.store.require<RunRecord>('run', receipt.runId);
    const base = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'source.md', '## 条文 1.1\nBase facade reference.', 'file', 'text/markdown');
    const summary = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'summary.md', '## 条文 2.1\nGenerated facade summary.', 'file', 'text/markdown', [base]);
    const unselected = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'unselected.md', 'Unselected candidate must stay outside knowledge.', 'file', 'text/markdown', [base]);

    withoutPolicy = new ProjectKnowledge(service.store, service.auth, service.artifacts, options, { request: async () => ({}), close: () => {} });
    const deniedPolicy = await withoutPolicy.tool(record(), [summary]).execute('no-policy', { action: 'enqueue', sourceRef: summary });
    assert.equal(code(deniedPolicy), 'knowledge_ingest_policy_required');
    assert.equal(service.store.all('knowledge_job').length, 0);
    await withoutPolicy.close(); withoutPolicy = undefined;

    let failedSource = ''; let searchableSource = '';
    const process = { request: async <T>(action: string, payload: any): Promise<T> => {
      if (action === 'prepare') return { content: payload.content, metadata: { normative: false }, clauses: [{ clauseId: '2.1', content: 'Generated facade summary.' }], chunks: [{ index: 0, start: 0, end: payload.content.length, content: payload.content }], profile: 'fixture-profile' } as T;
      if (action === 'upsert' && payload.sourceId === failedSource) throw new KnowledgeProcessError('knowledge_backend_unavailable');
      if (action === 'search') {
        const active = payload.active.find((entry: any) => entry.sourceId === searchableSource);
        return { results: active ? [{ sourceId: active.sourceId, generation: active.generation, content: 'Generated facade summary.', score: 0.75, metadata: { chunk_id: 0 } }] : [] } as T;
      }
      return {} as T;
    }, close: () => {} };
    knowledge = new ProjectKnowledge(service.store, service.auth, service.artifacts, { ...options, agentIngestProjects: [task.project.projectId] }, process);
    const deniedScope = await knowledge.tool(record(), [base]).execute('not-delegated', { action: 'enqueue', sourceRef: summary });
    assert.equal(code(deniedScope), 'knowledge_source_not_delegated');

    const accepted = await knowledge.tool(record(), [summary]).execute('enqueue-summary', { action: 'enqueue', sourceRef: summary });
    assert.equal(code(accepted), undefined); const acceptedJob = JSON.parse(text(accepted));
    await eventually(() => knowledge!.job(actor, acceptedJob.jobId).state === 'indexed', 'authorized source did not index');
    searchableSource = summary.artifactId;
    const published = knowledge.list(actor, task.project.projectId).sources.find(source => source.sourceId === summary.artifactId)!;
    assert.equal(published.generated, true);
    assert.deepEqual(service.artifacts.get(published.sourceRef).parentRefs, [base], 'generated summary preserves its source reference');
    assert.ok(!knowledge.list(actor, task.project.projectId).sources.some(source => source.sourceId === unselected.artifactId), 'unselected candidate is not automatically indexed');
    assert.equal(service.store.all('knowledge_job').length, 1, 'ordinary chat and unselected candidates create no hidden jobs');

    const searched = await knowledge.tool(record(), [summary]).execute('search', { action: 'search', query: 'facade summary', topK: 3 });
    assert.equal(JSON.parse(text(searched)).results[0].sourceId, summary.artifactId);
    const read = await knowledge.tool(record(), [summary]).execute('read', { action: 'read', sourceId: summary.artifactId, generation: published.generation, clauseId: '2.1' });
    assert.equal(JSON.parse(text(read)).status, 'found');
    const status = await knowledge.tool(record(), [summary]).execute('status', { action: 'status', jobId: acceptedJob.jobId });
    assert.equal(JSON.parse(text(status)).state, 'indexed');

    const pdf = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'scan.pdf', 'not extracted text', 'pdf', 'application/pdf');
    const unsupported = await knowledge.tool(record(), [pdf]).execute('unsupported', { action: 'enqueue', sourceRef: pdf });
    assert.equal(code(unsupported), 'knowledge_extraction_unsupported');

    const optional = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'optional.md', 'Optional index failure.', 'file', 'text/markdown', [base]);
    failedSource = optional.artifactId;
    const failed = await knowledge.tool(record(), [optional]).execute('optional-failure', { action: 'enqueue', sourceRef: optional });
    const failedJob = JSON.parse(text(failed));
    await eventually(() => knowledge!.job(actor, failedJob.jobId).state === 'failed', 'optional job did not expose failure');
    assert.equal(knowledge.job(actor, failedJob.jobId).errorCode, 'knowledge_backend_unavailable');
    finishDesign();
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'design run did not complete');
    const completed = service.getRun(actor, receipt.runId).run;
    assert.equal(completed.outcome, 'succeeded'); assert.equal(completed.completion?.summary, undefined);
    assert.equal(knowledge.job(actor, failedJob.jobId).state, 'failed', 'design completion does not rewrite the optional job result');
  } finally {
    finishDesign(); await knowledge?.close(); await withoutPolicy?.close(); await service.close(); rmSync(directory, { recursive: true, force: true });
  }
});
