// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { MemoryError, parse, canonical, MAX_FRAME } from '../contracts/index.js';
import type { LearningEvent, Scope, Modules, Feedback, BackfillRequest, BackfillPage } from '../contracts/index.js';
import type { ExperienceMemory } from './index.js';

/** Commands on a private, trusted host connection. PolicyPort still checks each scoped operation. */
export async function dispatch(memory: ExperienceMemory, method: string, raw: unknown): Promise<unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Buffer.byteLength(canonical(raw)) > MAX_FRAME) throw new MemoryError('invalid_payload');
  const params = raw as Record<string, unknown>;
  if (method === 'modules') return memory.modules();
  if (method === 'switch') return memory.switchModules(parse<Modules>('modules', params.modules), positive(params.expected));
  if (method === 'tick') return { job: await memory.runNext() ?? null, indexed: await memory.flushIndex() };
  const scope = parse<Scope>('scope', params.scope);
  if (method === 'ingest') { const event = parse<LearningEvent>('event', params.event); if (canonical(scope) !== canonical(event.scope)) throw new MemoryError('invalid_scope'); return memory.ingest(event); }
  if (method === 'list') return memory.list(scope, optionalString(params.after), optionalLimit(params.limit));
  if (method === 'jobs') return memory.jobs(scope, optionalString(params.after), optionalLimit(params.limit));
  if (method === 'read') return memory.read(scope, requiredString(params.id), choice<'abstract' | 'overview' | 'detail'>(params.level ?? 'abstract', ['abstract', 'overview', 'detail']), params.management === true);
  if (method === 'search') return memory.search(scope, requiredString(params.query), params.environment as Record<string, string> | undefined, optionalLimit(params.limit, 5));
  if (method === 'feedback') return memory.feedback(scope, parse<Feedback>('feedback', params.feedback));
  if (method === 'reindex') return memory.reindex(scope);
  if (method === 'recover') return memory.recover(scope);
  if (method === 'backfill.start') return memory.startBackfill(scope, parse<BackfillRequest>('backfill', params.request));
  if (method === 'backfill.append') return memory.appendBackfill(scope, requiredString(params.id), parse<BackfillPage>('backfillPage', params.page));
  if (method === 'backfill.status') return memory.backfillStatus(scope, requiredString(params.id));
  if (method === 'backfill.cancel') return memory.cancelBackfill(scope, requiredString(params.id));
  if (method === 'retry') return memory.retry(scope, requiredString(params.id));
  if (method === 'history') return memory.history(scope, requiredString(params.id));
  if (method === 'similar') return memory.similar(scope, requiredString(params.id), optionalLimit(params.limit, 8));
  if (method === 'export') return memory.exportProcedure(scope, requiredString(params.id));
  if (method === 'merge') {
    if (!Array.isArray(params.sources) || params.sources.length > 31) throw new MemoryError('invalid_payload');
    const sources = params.sources.map(value => { if (!value || typeof value !== 'object') throw new MemoryError('invalid_payload'); const item = value as Record<string, unknown>; return { id: requiredString(item.id), revision: positive(item.revision) }; });
    return memory.merge(scope, { targetId: requiredString(params.targetId), expected: positive(params.expected), sources, key: requiredString(params.key), actor: requiredString(params.actor) });
  }
  if (method === 'cancel') return memory.cancel(scope, requiredString(params.id));
  if (method === 'revoke') return memory.revoke(scope, requiredString(params.sourceId));
  if (method === 'maintain') return memory.maintain(scope, params.dryRun === true);
  if (method === 'consolidate') return memory.consolidate(scope, requiredString(params.key), params.dryRun === true);
  if (method === 'consolidation.report') return memory.consolidationReport(scope, requiredString(params.id));
  if (method === 'backup.create') return memory.createBackup(scope, params.ttlMs === undefined ? undefined : positive(params.ttlMs));
  if (method === 'backup.restore') return memory.restoreBackup(scope, requiredString(params.id), requiredString(params.key));
  if (method === 'purge') {
    if (!Array.isArray(params.ids)) throw new MemoryError('invalid_payload');
    return memory.purge(scope, params.ids.map(requiredString), requiredString(params.key));
  }
  if (method === 'mutate') return memory.mutate(scope, { id: requiredString(params.id), expected: positive(params.expected), key: requiredString(params.key), action: choice(params.action, ['publish', 'reject', 'archive', 'restore', 'pin', 'unpin']), actor: requiredString(params.actor) });
  if (method === 'rollback') return memory.rollback(scope, { id: requiredString(params.id), expected: positive(params.expected), revision: positive(params.revision), key: requiredString(params.key), actor: requiredString(params.actor) });
  throw new MemoryError('method_unknown');
}
function requiredString(value: unknown): string { if (typeof value !== 'string' || !value || value.length > 16000) throw new MemoryError('invalid_payload'); return value; }
function optionalString(value: unknown): string { return value === undefined ? '' : requiredString(value); }
function positive(value: unknown): number { if (!Number.isSafeInteger(value) || (value as number) < 1) throw new MemoryError('invalid_payload'); return value as number; }
function optionalLimit(value: unknown, fallback = 100): number { const limit = value === undefined ? fallback : positive(value); if (limit > 1000) throw new MemoryError('invalid_page'); return limit; }
function choice<T extends string>(value: unknown, values: T[]): T { if (!values.includes(value as T)) throw new MemoryError('invalid_payload'); return value as T; }
