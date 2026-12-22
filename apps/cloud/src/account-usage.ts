// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Worker } from 'node:worker_threads';
import { dirname, join } from 'node:path';
import type { AccountUsage } from '@aimo/contracts';
import { fail } from './store.js';

// SQLite aggregation runs off the HTTP/model event loop, using independent read-only handles.
// Only aggregates cross the worker boundary; prompts and credentials never do.
const reader = String.raw`
const { workerData, parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
let cloud, durable;
try {
  cloud = new DatabaseSync(workerData.cloudPath, { readOnly: true });
  durable = new DatabaseSync(workerData.durablePath, { readOnly: true });
  cloud.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
  durable.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
  const roots = cloud.prepare("SELECT d.durable_id FROM durable_conversations d JOIN records r ON r.bucket='conversation' AND r.id=d.conversation_id WHERE d.runtime='durable-1' AND d.durable_id IS NOT NULL AND json_extract(r.data,'$.principalId')=?").all(workerData.principalId).map(row => row.durable_id);
  // Workers inherit ownership through the Durable owner chain. UNION deduplicates any
  // independently registered descendant, so every assistant entry contributes once.
  const rows = durable.prepare(
    "WITH RECURSIVE owned(id) AS (SELECT CAST(value AS INTEGER) FROM json_each(?) UNION SELECT c.id FROM conversations c JOIN owned o ON c.owner_conversation_id=o.id), " +
    "usage AS (SELECT m.value AS model FROM owned o JOIN entries e ON e.conversation_id=o.id JOIN json_each(e.record, CASE WHEN json_extract(e.record,'$.kind') IN ('aimo.canvas_model','aimo.worker_batch_model') THEN '$.data.model' ELSE '$.model' END) m WHERE json_extract(e.record,'$.kind') IN ('pi.assistant','aimo.canvas_model','aimo.worker_batch_model')) " +
    "SELECT COALESCE(json_extract(model,'$.provider'),'unknown') provider, COALESCE(json_extract(model,'$.model'),'unknown') model, count(*) calls, " +
    "sum(COALESCE(json_extract(model,'$.usage.input'),0)) inputTokens, sum(COALESCE(json_extract(model,'$.usage.output'),0)) outputTokens, " +
    "sum(COALESCE(json_extract(model,'$.usage.cacheRead'),0)) cacheReadTokens, sum(COALESCE(json_extract(model,'$.usage.cacheWrite'),0)) cacheWriteTokens, " +
    "sum(COALESCE(json_extract(model,'$.usage.totalTokens'), COALESCE(json_extract(model,'$.usage.input'),0)+COALESCE(json_extract(model,'$.usage.output'),0)+COALESCE(json_extract(model,'$.usage.cacheRead'),0)+COALESCE(json_extract(model,'$.usage.cacheWrite'),0))) totalTokens, " +
    "sum(CASE WHEN json_type(model,'$.usage.cost.total') IN ('integer','real') THEN json_extract(model,'$.usage.cost.total') ELSE 0 END) estimatedCostUsd, " +
    "sum(CASE WHEN json_type(model,'$.usage.cost.total') IN ('integer','real') THEN 0 ELSE 1 END) missingCostCalls, " +
    "min(json_extract(model,'$.timestamp')) firstAt, max(json_extract(model,'$.timestamp')) lastAt FROM usage GROUP BY 1,2 ORDER BY 1,2"
  ).all(JSON.stringify(roots));
  parentPort.postMessage({ rows });
} catch { parentPort.postMessage({ error: true }); }
finally { durable?.close(); cloud?.close(); }
`;

type UsageRow = AccountUsage['models'][number] & { firstAt: number | null; lastAt: number | null };
const countKeys = ['calls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'estimatedCostUsd', 'missingCostCalls'] as const;

/** Per-account, short-lived single-flight cache. A hover cannot scan on the model loop. */
export class AccountUsageReader {
  private readonly cache = new Map<string, { expires: number; pending: Promise<AccountUsage> }>();
  private readonly workers = new Set<Worker>();
  private closed = false;
  constructor(private readonly cloudPath: string, private readonly ttlMs = 30_000) {}

  read(principalId: string): Promise<AccountUsage> {
    if (this.closed) fail(503, 'account_usage_unavailable', 'storage', 'Account usage is unavailable.');
    const cached = this.cache.get(principalId);
    if (cached && cached.expires > Date.now()) return cached.pending;
    if (this.workers.size >= 2) fail(503, 'account_usage_busy', 'storage', 'Account usage is refreshing. Try again shortly.');
    for (const [key, value] of this.cache) if (value.expires <= Date.now()) this.cache.delete(key);
    if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
    const pending = this.load(principalId).catch(error => { this.cache.delete(principalId); throw error; });
    this.cache.set(principalId, { expires: Date.now() + this.ttlMs, pending });
    return pending;
  }

  private load(principalId: string): Promise<AccountUsage> {
    return new Promise<AccountUsage>((resolve, reject) => {
      const worker = new Worker(reader, { eval: true, workerData: { cloudPath: this.cloudPath, durablePath: join(dirname(this.cloudPath), 'durable.sqlite'), principalId } });
      this.workers.add(worker);
      let settled = false;
      const finish = (rows?: UsageRow[]) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.workers.delete(worker);
        if (!rows) { reject(new Error('Account usage read is unavailable.')); return; }
        const totals = { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, estimatedCostUsd: 0, missingCostCalls: 0 };
        const dates = rows.flatMap(row => [row.firstAt, row.lastAt]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8.64e15);
        const models = rows.map(({ firstAt: _first, lastAt: _last, ...row }) => { for (const key of countKeys) totals[key] += row[key]; return row; });
        resolve({ ...totals, asOf: new Date().toISOString(), periodStart: dates.length ? new Date(Math.min(...dates)).toISOString() : null, periodEnd: dates.length ? new Date(Math.max(...dates)).toISOString() : null, scope: 'durable-assistant-and-workers', currency: 'USD', costBasis: 'recorded-catalog-estimate', excluded: ['auxiliary-model-calls', 'legacy-conversations'], models });
      };
      const timer = setTimeout(() => { finish(); void worker.terminate(); }, 10_000);
      worker.once('message', (message: { rows?: UsageRow[] }) => finish(message.rows));
      worker.once('error', () => finish());
      worker.once('exit', () => finish());
    }).catch(() => fail(503, 'account_usage_unavailable', 'storage', 'Recorded account usage is temporarily unavailable.'));
  }

  async close(): Promise<void> { this.closed = true; this.cache.clear(); await Promise.all([...this.workers].map(worker => worker.terminate())); }
}
