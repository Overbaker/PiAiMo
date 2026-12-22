// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { withBackgroundCapture } from './experience.js';
import { assertContract, canonicalJson, type ArtifactRef, type KnowledgeToolRequest } from '@aimo/contracts';
import type { CallIdentity, HostApi, HostContext, MemoryResult } from '@aimo/host-api';
import type { Actor } from '../auth.js';
import type { Store } from '../store.js';
import { fail } from '../store.js';
import type { RunRecord } from '../records.js';
import type { HostAuthority } from '../host/authorization.js';
import { cloudRefusal } from '../host/cloud-refusal.js';
import { KnowledgeProcessError } from '../knowledge/process.js';
import type { ProjectKnowledge } from '../knowledge/service.js';
import type { ExperienceLibraries } from '../experience/libraries.js';
import { captureGatePrompt } from '../experience/gate.js';

export interface CloudMemoryOptions {
  store: Store;
  authority: Pick<HostAuthority, 'authorize'>;
  actor(context: HostContext): Actor;
  knowledge?: ProjectKnowledge;
  experience?: ExperienceLibraries;
}
export function createCloudMemoryServices(options: CloudMemoryOptions): Pick<HostApi, 'knowledge' | 'experience'> {
  const { store, authority, actor, knowledge, experience } = options;
  const allowed = (context: HostContext) => {
    const value = authority.authorize(context);
    if (!value.ok) fail(403, 'unauthorized', 'auth', value.error.message);
    if (context.signal?.aborted) fail(409, 'aborted', 'conflict', 'The memory request was aborted.');
  };
  const call = async <T>(context: HostContext, work: () => T | Promise<T>): Promise<MemoryResult<T>> => {
    try {
      allowed(context);
      const value = await work();
      allowed(context);
      return { ok: true, value };
    } catch (error) {
      if (error instanceof KnowledgeProcessError) return { ok: false, error: { code: 'knowledge_unavailable', message: error.code } };
      const result = cloudRefusal(error, 'memory');
      if (result) return result;
      throw error;
    }
  };
  const run = (context: HostContext, identity?: CallIdentity, runId?: string): RunRecord => {
    const id = runId ?? (identity ? store.get<string>('durable_task_run', identity.taskId) : store.get<string>('durable_active_run', context.conversationId));
    const record = id ? store.get<RunRecord>('run', id) : undefined;
    if (!record?.durable || record.projectId !== context.projectId || record.principalId !== context.principalId || record.run.conversationId !== context.conversationId) {
      fail(403, 'memory_run_forbidden', 'auth', 'Memory requires a Durable run owned by this conversation and principal.');
    }
    return record;
  };
  return {
    ...(knowledge ? { knowledge: {
      request: (context: HostContext, identity: CallIdentity, raw: KnowledgeToolRequest) => call(context, async () => {
        const record = run(context, identity);
        const input = assertContract<KnowledgeToolRequest>('KnowledgeToolRequest', raw);
        if (input.action === 'search') {
          const request = assertContract<{ query: string; topK?: number }>('KnowledgeSearchRequest', { query: input.query, ...(input.topK === undefined ? {} : { topK: input.topK }) });
          return knowledge.search(actor(context), context.projectId, request.query, request.topK);
        }
        if (input.action === 'read') return knowledge.read(actor(context), context.projectId, assertContract<string>('ProtocolId', input.sourceId), input.generation, input.clauseId);
        if (input.action === 'status') {
          const job = knowledge.job(actor(context), assertContract<string>('ProtocolId', input.jobId));
          if (job.projectId !== context.projectId) fail(403, 'knowledge_job_forbidden', 'auth', 'Job belongs to another project.');
          return job;
        }
        const ref = assertContract<ArtifactRef>('ArtifactRef', input.sourceRef);
        if (!knowledge.options.agentIngestProjects?.includes(context.projectId)) fail(403, 'knowledge_ingest_policy_required', 'auth', 'Project ingest policy is required.');
        if (record.run.phase === 'terminal' || record.run.cancelSummary.requested) fail(409, 'knowledge_run_stopped', 'conflict', 'Run no longer accepts indexing requests.');
        const refs = [...record.run.frozenInputRefs, ...record.run.artifactRefs, ...(record.run.deliverableRefs ?? [])];
        if (!refs.some(value => canonicalJson(value) === canonicalJson(ref))) fail(403, 'knowledge_source_not_delegated', 'auth', 'Source was not delegated for indexing.');
        return knowledge.enqueue(actor(context), context.projectId, ref, canonicalJson([record.run.runId, identity.taskId, identity.callId]));
      }),
    } } : {}),
    ...(experience ? { experience: {
      run: (context: HostContext, identity?: CallIdentity, runId?: string) => call(context, () => {
        const record = run(context, identity, runId);
        return { runId: record.run.runId, phase: record.run.phase, intent: record.run.frozenInput.intent };
      }),
      recall: (context: HostContext, runId: string, query: string) => call(context, () => {
        assertContract('KnowledgeSearchRequest', { query });
        const record = run(context, undefined, runId);
        const recall = experience.recall(record, query);
        if (recall) { record.experienceRecall = recall.evidence; store.put('run', runId, record); }
        return recall;
      }),
      read: (context: HostContext, libraryId: string, entryId: string) => call(context, () => {
        if (libraryId !== 'shared' && libraryId !== context.projectId) fail(403, 'experience_library_forbidden', 'auth', 'Library is outside the conversation project.');
        return experience.entry(actor(context), libraryId, entryId);
      }),
      capture: (context, runId, gate) => call(context, () => withBackgroundCapture({ store }, () => experience.capture(run(context, undefined, runId), async (facts, signal) => {
        allowed(context);
        const answer = await gate(captureGatePrompt(facts), context.signal ? AbortSignal.any([context.signal, signal]) : signal);
        allowed(context);
        return answer;
      }), context.signal)),
      write: (context: HostContext, runId: string, note?: string) => call(context, () => {
        run(context, undefined, runId);
        return experience.writeManual(actor(context), context.projectId, runId, note);
      }),
    } } : {}),
  };
}
