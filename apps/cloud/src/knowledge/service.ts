// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { assertContract, canonicalJson, parseJson } from '@aimo/contracts';
import type { ArtifactRef, KnowledgeJob, KnowledgeList, KnowledgeSearchResult, KnowledgeSource, KnowledgeToolRequest } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { Auth } from '../auth.js';
import { Artifacts } from '../artifacts.js';
import { CloudError, Store, bytesHash, digest, fail, now } from '../store.js';
import type { RunRecord } from '../records.js';
import { modelToolSchema } from '../tool-schema.js';
import { KnowledgeProcess, KnowledgeProcessError } from './process.js';
import type { KnowledgeProcessOptions } from './process.js';

export interface KnowledgeServiceOptions extends KnowledgeProcessOptions { agentIngestProjects?: string[]; }
interface JobRecord { job: KnowledgeJob; principalId: string; contentHash: string; }
interface CleanupRecord { projectId: string; sourceId: string; generation: string; }
interface Prepared { content: string; metadata: Record<string, unknown>; clauses: { clauseId: string; content: string }[]; chunks: { index: number; start: number; end: number; content: string }[]; profile: string; }
interface ProcessPort { request<T>(action: string, payload: unknown): Promise<T>; close(): void | Promise<void>; }

export function readKnowledgeConfiguration(path?: string): KnowledgeServiceOptions | undefined {
  if (!path) return undefined;
  const value = parseJson<KnowledgeServiceOptions>(readFileSync(path, 'utf8'));
  for (const field of ['python', 'database', 'model', 'revision', 'cache'] as const) if (typeof value[field] !== 'string' || !value[field]) throw new Error('knowledge_configuration_invalid');
  if (!Number.isInteger(value.dimension) || value.dimension < 1 || value.dimension > 65536) throw new Error('knowledge_dimension_invalid');
  if (value.agentIngestProjects && (!Array.isArray(value.agentIngestProjects) || value.agentIngestProjects.some(id => typeof id !== 'string'))) throw new Error('knowledge_ingest_policy_invalid');
  return value;
}

/** Source artifacts + Store jobs/manifests are authoritative; vectors can be rebuilt. */
export class ProjectKnowledge {
  /** Host assembly only; never registered as an agent tool. Keeps one physical worker owner. */
  indexDriver(): Pick<ProcessPort, 'request'> { return { request: (action, payload) => this.process.request(action, payload) }; }
  private readonly process: ProcessPort;
  private readonly queue: string[] = [];
  private readonly cleanupQueue: string[] = [];
  private pumping?: Promise<void>;
  private cleanupPumping?: Promise<void>;
  private stopped = false;
  readonly profile: string;
  constructor(private readonly store: Store, private readonly auth: Auth, private readonly artifacts: Artifacts, readonly options: KnowledgeServiceOptions, process?: ProcessPort) {
    this.process = process ?? new KnowledgeProcess(options);
    this.profile = digest({ model: options.model, revision: options.revision, dimension: options.dimension, chunker: 'medix-window-v1', chunkSize: 1024, overlap: 100 });
    for (const record of store.all<JobRecord>('knowledge_job')) if (['queued', 'running'].includes(record.job.state)) {
      record.job.state = 'queued'; store.put('knowledge_job', record.job.jobId, record); this.queue.push(record.job.jobId);
    }
    for (const record of store.all<CleanupRecord>('knowledge_cleanup')) this.cleanupQueue.push(this.cleanupKey(record));
    if (this.queue.length) queueMicrotask(() => this.pump());
    if (this.cleanupQueue.length) queueMicrotask(() => this.pumpCleanup());
  }
  private actor(principalId: string): Actor { return { kind: 'user', principalId, sessionId: '', csrfToken: '' }; }
  private sourceKey(projectId: string, sourceId: string): string { return projectId + ':' + sourceId; }
  private cleanupKey(record: CleanupRecord): string { return digest(record).slice(7); }
  private source(actor: Actor, projectId: string, sourceId: string): KnowledgeSource {
    this.auth.authorize(actor, projectId);
    const source = this.store.get<KnowledgeSource>('knowledge_source', this.sourceKey(projectId, sourceId));
    if (!source || source.deleted) fail(404, 'knowledge_source_missing', 'validation', 'Knowledge source is not available.');
    this.artifacts.authorize(actor, source.sourceRef); return source;
  }
  list(actor: Actor, projectId: string): KnowledgeList {
    this.auth.authorize(actor, projectId);
    const sources = this.store.all<KnowledgeSource>('knowledge_source').filter(source => {
      if (source.projectId !== projectId || source.deleted) return false;
      try { this.artifacts.authorize(actor, source.sourceRef); return true; } catch { return false; }
    });
    const jobs = this.store.all<JobRecord>('knowledge_job').filter(record => record.job.projectId === projectId).map(record => record.job);
    return { enabled: true, sources: sources.slice(-512), jobs: jobs.slice(-512) };
  }
  enqueue(actor: Actor, projectId: string, sourceRef: ArtifactRef, requestId: string): KnowledgeJob {
    if (this.stopped) fail(503, 'knowledge_stopped', 'capability', 'Knowledge worker is stopping.');
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'A project user must authorize indexing.');
    this.auth.authorize(actor, projectId); const artifact = this.artifacts.authorize(actor, sourceRef);
    if (artifact.projectId !== projectId || artifact.availability !== 'available') fail(403, 'knowledge_source_forbidden', 'auth', 'Source is not available in this project.');
    if (!(artifact.mediaType.startsWith('text/') || ['json', 'code'].includes(artifact.kind))) fail(409, 'knowledge_extraction_unsupported', 'capability', 'Provide an authorized extracted text artifact for this source.');
    if (artifact.size > 1024 * 1024) fail(413, 'knowledge_source_too_large', 'capability', 'Split this source into text artifacts no larger than 1 MiB.');
    const identity = { projectId, sourceRef, contentHash: artifact.contentHash, profile: this.profile };
    const identityHash = digest(identity); const jobId = identityHash.slice(7); const requestKey = projectId + ':' + actor.principalId + ':' + requestId;
    const priorRequest = this.store.get<{ hash: string; jobId: string }>('knowledge_request', requestKey);
    if (priorRequest && (priorRequest.hash !== identityHash || priorRequest.jobId !== jobId)) fail(409, 'knowledge_request_conflict', 'conflict', 'Index request was replayed with a different source.');
    const prior = this.store.get<JobRecord>('knowledge_job', jobId);
    if (priorRequest && prior) return prior.job;
    const active = this.store.get<KnowledgeSource>('knowledge_source', this.sourceKey(projectId, sourceRef.artifactId));
    if (prior && (['queued', 'running'].includes(prior.job.state) || prior.job.state === 'indexed' && active?.generation === jobId && !active.deleted)) {
      this.store.transaction(() => {
        this.store.admit();
        this.store.put('knowledge_request', requestKey, { hash: identityHash, jobId });
      });
      return prior.job;
    }
    if (this.queue.length >= 64) fail(429, 'knowledge_queue_full', 'busy', 'Knowledge queue is full.');
    const sourceIds = new Set(this.store.all<KnowledgeSource>('knowledge_source').filter(source => source.projectId === projectId && !source.deleted).map(source => source.sourceId));
    for (const pending of this.store.all<JobRecord>('knowledge_job')) if (pending.job.projectId === projectId && ['queued', 'running'].includes(pending.job.state)) sourceIds.add(pending.job.sourceRef.artifactId);
    if (!sourceIds.has(sourceRef.artifactId) && sourceIds.size >= 512) fail(413, 'knowledge_source_limit', 'capability', 'Project knowledge source capacity reached.');
    const job: KnowledgeJob = { jobId, projectId, sourceRef, generation: jobId, profile: this.profile, state: 'queued', createdAt: prior?.job.createdAt ?? now(), updatedAt: now() };
    this.store.transaction(() => {
      this.store.admit(); this.store.put('knowledge_request', requestKey, { hash: identityHash, jobId });
      this.store.put('knowledge_requested', this.sourceKey(projectId, sourceRef.artifactId), jobId);
      this.store.put('knowledge_job', jobId, { job, principalId: actor.principalId, contentHash: artifact.contentHash } satisfies JobRecord);
    });
    this.queue.push(jobId); queueMicrotask(() => this.pump()); return job;
  }
  job(actor: Actor, jobId: string): KnowledgeJob {
    const record = this.store.require<JobRecord>('knowledge_job', jobId);
    this.auth.authorize(actor, record.job.projectId); this.artifacts.authorize(actor, record.job.sourceRef); return record.job;
  }
  private text(actor: Actor, ref: ArtifactRef): string {
    const artifact = this.artifacts.authorize(actor, ref); const bytes = readFileSync(this.artifacts.path(ref));
    if (bytes.length > 1024 * 1024 || bytesHash(bytes) !== artifact.contentHash) fail(409, 'knowledge_source_changed', 'storage', 'Source content no longer matches its immutable record.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  private pump(): void {
    if (this.pumping || this.stopped) return;
    this.pumping = (async () => {
      while (this.queue.length && !this.stopped) {
        const key = this.queue.shift()!; await this.index(key);
      }
    })().finally(() => { this.pumping = undefined; if (this.queue.length && !this.stopped) this.pump(); });
  }
  private async index(jobId: string): Promise<void> {
    const record = this.store.require<JobRecord>('knowledge_job', jobId); const job = record.job; const actor = this.actor(record.principalId);
    if (job.state !== 'queued') return;
    const sourceKey = this.sourceKey(job.projectId, job.sourceRef.artifactId);
    try {
      job.state = 'running'; job.updatedAt = now(); this.store.put('knowledge_job', jobId, record);
      const text = this.text(actor, job.sourceRef);
      const prepared = await this.process.request<Prepared>('prepare', { content: text });
      for (let offset = 0; offset < prepared.chunks.length; offset += 64) {
        if (this.stopped || this.store.get<string>('knowledge_requested', sourceKey) !== jobId) throw new KnowledgeProcessError('knowledge_superseded');
        await this.process.request('upsert', { projectId: job.projectId, sourceId: job.sourceRef.artifactId, generation: job.generation, chunks: prepared.chunks.slice(offset, offset + 64).map(chunk => ({ ...chunk, metadata: prepared.metadata })) });
      }
      this.store.transaction(() => {
        this.auth.authorize(actor, job.projectId); const artifact = this.artifacts.authorize(actor, job.sourceRef);
        if (this.stopped || this.store.get<string>('knowledge_requested', sourceKey) !== jobId || artifact.contentHash !== record.contentHash) throw new KnowledgeProcessError('knowledge_superseded');
        const source: KnowledgeSource = { sourceId: job.sourceRef.artifactId, projectId: job.projectId, sourceRef: job.sourceRef, generation: job.generation, profile: job.profile, title: artifact.name, generated: artifact.origin === 'generated', deleted: false, indexedAt: now() };
        this.store.put('knowledge_source', sourceKey, source); job.state = 'indexed'; job.chunks = prepared.chunks.length; job.updatedAt = now(); this.store.put('knowledge_job', jobId, record);
      });
    } catch (error) {
      job.state = this.stopped ? 'queued' : error instanceof KnowledgeProcessError && error.code === 'knowledge_superseded' ? 'cancelled' : 'failed';
      job.errorCode = error instanceof KnowledgeProcessError ? error.code : 'knowledge_index_failed'; job.updatedAt = now(); this.store.put('knowledge_job', jobId, record);
    }
    this.enqueueCleanupForSource(job.projectId, job.sourceRef.artifactId);
  }
  async search(actor: Actor, projectId: string, query: string, topK = 5): Promise<KnowledgeSearchResult> {
    const sources = this.list(actor, projectId).sources.filter(source => source.profile === this.profile);
    const result = await this.process.request<{ results: { sourceId: string; generation: string; content: string; score: number; metadata: { chunk_id: number } }[] }>('search', { projectId, query, topK, active: sources.map(source => ({ sourceId: source.sourceId, generation: source.generation })) });
    const results: KnowledgeSearchResult['results'] = [];
    for (const hit of result.results) {
      try {
        const source = this.source(actor, projectId, hit.sourceId);
        if (source.generation !== hit.generation) continue;
        results.push({ sourceRef: source.sourceRef, sourceId: source.sourceId, generation: source.generation, content: hit.content, score: hit.score, chunkId: hit.metadata.chunk_id });
      } catch { /* Revoked after the vector query: do not disclose the cached hit. */ }
    }
    return assertContract('KnowledgeSearchResult', { status: results.length ? 'found' : 'empty', results });
  }
  async read(actor: Actor, projectId: string, sourceId: string, generation?: string, clauseId?: string): Promise<unknown> {
    const source = this.source(actor, projectId, sourceId);
    if (generation && generation !== source.generation) fail(409, 'knowledge_source_changed', 'conflict', 'Knowledge source version changed.');
    const prepared = await this.process.request<Prepared>('prepare', { content: this.text(actor, source.sourceRef) });
    if (this.source(actor, projectId, sourceId).generation !== source.generation) fail(409, 'knowledge_source_changed', 'conflict', 'Knowledge source changed during read.');
    if (!clauseId) return { status: 'found', sourceRef: source.sourceRef, generation: source.generation, content: prepared.content, metadata: prepared.metadata };
    const clauses = prepared.clauses.filter(clause => clause.clauseId === clauseId);
    return { status: clauses.length === 1 ? 'found' : clauses.length ? 'ambiguous' : 'not_found', sourceRef: source.sourceRef, generation: source.generation, clauses, metadata: prepared.metadata };
  }
  async remove(actor: Actor, projectId: string, sourceId: string): Promise<void> {
    this.auth.authorize(actor, projectId);
    const key = this.sourceKey(projectId, sourceId); const source = this.store.get<KnowledgeSource>('knowledge_source', key);
    const jobId = this.store.get<string>('knowledge_requested', key); const pending = jobId ? this.store.get<JobRecord>('knowledge_job', jobId) : undefined;
    if (!source && !pending) fail(404, 'knowledge_source_missing', 'validation', 'Knowledge source is not available.');
    this.artifacts.authorize(actor, source?.sourceRef ?? pending!.job.sourceRef);
    const cleanup = new Map<string, CleanupRecord>();
    for (const record of this.store.all<JobRecord>('knowledge_job')) {
      if (record.job.projectId !== projectId || record.job.sourceRef.artifactId !== sourceId) continue;
      const intent = { projectId, sourceId, generation: record.job.generation };
      cleanup.set(this.cleanupKey(intent), intent);
    }
    if (source) {
      const intent = { projectId, sourceId, generation: source.generation };
      cleanup.set(this.cleanupKey(intent), intent);
    }
    this.store.transaction(() => {
      if (source) { source.deleted = true; this.store.put('knowledge_source', key, source); }
      if (pending && ['queued', 'running'].includes(pending.job.state)) { pending.job.state = 'cancelled'; pending.job.updatedAt = now(); this.store.put('knowledge_job', pending.job.jobId, pending); }
      this.store.put('knowledge_requested', key, 'deleted');
      for (const [cleanupId, intent] of cleanup) this.store.put('knowledge_cleanup', cleanupId, intent);
    });
    for (const cleanupId of cleanup.keys()) if (!this.cleanupQueue.includes(cleanupId)) this.cleanupQueue.push(cleanupId);
    this.pumpCleanup();
    await this.cleanupPumping;
  }
  private enqueueCleanupForSource(projectId: string, sourceId: string): void {
    for (const record of this.store.all<CleanupRecord>('knowledge_cleanup')) {
      if (record.projectId !== projectId || record.sourceId !== sourceId) continue;
      const cleanupId = this.cleanupKey(record);
      if (!this.cleanupQueue.includes(cleanupId)) this.cleanupQueue.push(cleanupId);
    }
    if (this.cleanupQueue.length) this.pumpCleanup();
  }
  private pumpCleanup(): void {
    if (this.cleanupPumping || this.stopped) return;
    this.cleanupPumping = (async () => {
      while (this.cleanupQueue.length && !this.stopped) await this.cleanupOne(this.cleanupQueue.shift()!);
    })().finally(() => { this.cleanupPumping = undefined; });
  }
  private async cleanupOne(cleanupId: string): Promise<void> {
    const intent = this.store.get<CleanupRecord>('knowledge_cleanup', cleanupId);
    if (!intent) return;
    const sourceKey = this.sourceKey(intent.projectId, intent.sourceId);
    const source = this.store.get<KnowledgeSource>('knowledge_source', sourceKey);
    if (source && !source.deleted && source.generation === intent.generation) {
      this.store.delete('knowledge_cleanup', cleanupId);
      return;
    }
    const requested = this.store.get<string>('knowledge_requested', sourceKey);
    const requestedJob = requested ? this.store.get<JobRecord>('knowledge_job', requested) : undefined;
    if (requestedJob?.job.generation === intent.generation && ['queued', 'running'].includes(requestedJob.job.state)) return;
    try { await this.process.request('delete', intent); } catch { return; }
    this.store.transaction(() => {
      const current = this.store.get<CleanupRecord>('knowledge_cleanup', cleanupId);
      if (current && canonicalJson(current) === canonicalJson(intent)) this.store.delete('knowledge_cleanup', cleanupId);
    });
  }
  tool(record: RunRecord, delegatedRefs?: ArtifactRef[]): ToolDefinition {
    return { name: 'aimo_knowledge', label: 'Project knowledge', description: 'Search/read project sources, enqueue authorized source indexing, or inspect an index job. Embedding and vector writes run as ordinary background jobs, not model agents. Enqueue requires project ingest policy and delegated source scope. Missing backend is unavailable, not empty.', parameters: modelToolSchema('KnowledgeToolRequest') as never,
      execute: async (callId, raw) => {
        try {
          const args = assertContract<KnowledgeToolRequest>('KnowledgeToolRequest', raw); const actor = this.actor(record.principalId); this.auth.authorize(actor, record.projectId);
          let result: unknown;
          if (args.action === 'search') {
            const query = assertContract<{ query: string; topK?: number }>('KnowledgeSearchRequest', { query: args.query, ...(args.topK ? { topK: args.topK } : {}) });
            result = await this.search(actor, record.projectId, query.query, query.topK);
          } else if (args.action === 'read') result = await this.read(actor, record.projectId, assertContract('ProtocolId', args.sourceId), args.generation, args.clauseId);
          else if (args.action === 'status') { result = this.job(actor, assertContract('ProtocolId', args.jobId)); if ((result as KnowledgeJob).projectId !== record.projectId) fail(403, 'knowledge_job_forbidden', 'auth', 'Job belongs to another project.'); }
          else {
            const ref = assertContract<ArtifactRef>('ArtifactRef', args.sourceRef);
            if (!this.options.agentIngestProjects?.includes(record.projectId)) fail(403, 'knowledge_ingest_policy_required', 'auth', 'Use the source Add to knowledge action or enable the project ingest policy.');
            const current = this.store.require<RunRecord>('run', record.run.runId);
            if (current.run.cancelSummary.requested || current.run.phase === 'terminal') fail(409, 'knowledge_run_stopped', 'conflict', 'Parent run no longer accepts indexing requests.');
            const refs = delegatedRefs ?? [...current.run.frozenInputRefs, ...current.run.artifactRefs, ...(current.run.deliverableRefs ?? [])];
            if (!refs.some(value => canonicalJson(value) === canonicalJson(ref))) fail(403, 'knowledge_source_not_delegated', 'auth', 'Source was not delegated for indexing.');
            result = this.enqueue(actor, record.projectId, ref, record.run.runId + ':' + callId);
          }
          return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
        } catch (error) { const code = error instanceof KnowledgeProcessError ? error.code : error instanceof CloudError ? error.error.code : 'knowledge_request_rejected'; return { content: [{ type: 'text', text: code }], details: { aimoErrorCode: code, aimoWorkerError: true } }; }
      },
    };
  }
  async close(): Promise<void> { this.stopped = true; await Promise.all([this.pumping, this.cleanupPumping, this.process.close()]); }
}
