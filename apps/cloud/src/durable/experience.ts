// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { setTimeout as delay } from 'node:timers/promises';
import type { AiMoSessionService } from '../sessions.js';
import type { RunRecord } from '../records.js';
import type { PreparedRunInput } from './run-inputs.js';
import { captureRetryable, MAX_CAPTURE_ATTEMPTS } from '../experience/libraries.js';
import { captureInputDigest } from '../experience/gate.js';
import { now } from '../store.js';

type Sessions = Pick<AiMoSessionService, 'store' | 'auth' | 'experience'>;
const actor = (record: RunRecord) => ({ kind: 'user' as const, principalId: record.principalId, sessionId: '', csrfToken: '' });
/** Called in the admission transaction for a new run. The request journal owns replay of this exact input. */
export function freezeDurableExperience(sessions: Sessions, record: RunRecord, submission: PreparedRunInput): PreparedRunInput {
  sessions.auth.authorize(actor(record), record.projectId);
  const key = record.run.runId;
  const frozen = sessions.store.get<{ text: string }>('durable_experience_context', key);
  let text = frozen?.text;
  if (!frozen) {
    const result = sessions.experience?.recall(record, record.run.frozenInput.intent);
    if (result) { record.experienceRecall = result.evidence; record.run.experienceRecall = result.evidence; }
    const coverage = sessions.experience?.recallMetrics(key)?.coverage;
    text = (result?.text ?? '') + (coverage === 'bounded' ? '\nExperience recall scanned a bounded subset; coverage is incomplete.' : '');
    sessions.store.put('durable_experience_context', key, { text });
  }
  if (!text) return submission;
  const suffix = '\n\n' + text;
  return { ...submission, text: submission.text + suffix, content: typeof submission.content === 'string'
    ? submission.content + suffix : [...submission.content, { type: 'text', text }] };
}

interface CaptureWork { runId: string; state: 'queued' | 'running' | 'done' | 'failed'; queuedAt: string; startedAt?: string; finishedAt?: string; queueMs?: number; elapsedMs?: number; captureState?: string; error?: string; nextAttemptAt?: number }
const workers = new WeakMap<object, { active: number; scheduled: boolean; timer?: ReturnType<typeof setTimeout> }>();
const bucket = 'durable_experience_capture';
/** Cooperative admission only: a running model call is never preempted or counted as released.
 * The authoritative active-run pointer excludes obsolete run projections; waiting_input does not block learning.
 */
function foregroundBusy(sessions: Pick<Sessions, 'store'>): boolean {
  return !!sessions.store.db.prepare(`SELECT 1 FROM records AS active JOIN records AS run
    ON run.bucket='run' AND run.id=json_extract(active.data,'$')
    WHERE active.bucket='durable_active_run' AND json_extract(run.data,'$.durable')=1
    AND json_extract(run.data,'$.run.phase') IN ('accepted','running','cancelling') LIMIT 1`).get();
}
/** A persistent ordinary-work queue. At most two captures, admitted only while Durable foreground is idle. */
export function resumeDurableExperience(sessions: Sessions): void {
  let state = workers.get(sessions);
  if (!state) {
    state = { active: 0, scheduled: false }; workers.set(sessions, state);
    // One service instance owns this store. Interrupted jobs retain original intake time.
    sessions.store.db.prepare("UPDATE records SET data=json_set(data,'$.state','queued') WHERE bucket=? AND json_extract(data,'$.state')='running'").run(bucket);
  }
  if (state.timer) { clearTimeout(state.timer); delete state.timer; }
  if (state.scheduled) return;
  state.scheduled = true;
  setImmediate(() => {
    state!.scheduled = false;
    try {
      while (state!.active < 2) {
        const row = sessions.store.db.prepare("SELECT data FROM records WHERE bucket=? AND json_extract(data,'$.state')='queued' AND COALESCE(json_extract(data,'$.nextAttemptAt'),0)<=? ORDER BY json_extract(data,'$.queuedAt'),id LIMIT 1").get(bucket, Date.now());
        if (!row) break;
        if (foregroundBusy(sessions)) {
          state!.timer = setTimeout(() => resumeDurableExperience(sessions), 1000);
          state!.timer.unref();
          return;
        }
        const work = JSON.parse(String(row.data)) as CaptureWork;
        work.state = 'running'; work.startedAt ??= now(); work.queueMs ??= Date.now() - Date.parse(work.queuedAt);
        sessions.store.put(bucket, work.runId, work); state!.active++;
        void (async () => {
          try {
            const record = sessions.store.require<RunRecord>('run', work.runId);
            sessions.auth.authorize(actor(record), record.projectId);
            if (record.run.phase !== 'terminal') throw new Error('run_not_terminal');
            const experience = sessions.experience;
            const prior = experience?.receipt(work.runId);
            const receipt = prior?.state === 'pending' && (prior.attempts ?? 1) >= MAX_CAPTURE_ATTEMPTS
              ? prior : await experience?.capture(record);
            work.captureState = receipt?.state ?? 'disabled';
            if (receipt?.state === 'pending' && (receipt.attempts ?? 1) < MAX_CAPTURE_ATTEMPTS) {
              work.state = 'queued'; work.nextAttemptAt = Math.max(Date.now() + 1000, experience!.captureReadyAt(receipt));
            } else if (receipt?.state === 'fallback' && captureRetryable(receipt, captureInputDigest(experience!.contextOf(record)))) {
              work.state = 'queued'; work.nextAttemptAt = Date.now() + 1000;
            } else if (receipt?.state === 'pending' || receipt?.state === 'fallback') {
              work.state = 'failed'; work.error = receipt.state === 'pending' ? 'capture_attempt_budget_exhausted' : receipt.reason;
            } else work.state = 'done';
          } catch { work.state = 'failed'; work.error = 'capture_unavailable'; }
          finally {
            if (work.state !== 'queued') { work.finishedAt = now(); work.elapsedMs = Date.now() - Date.parse(work.queuedAt); }
            try { sessions.store.put(bucket, work.runId, work); } catch { /* store shutdown; persisted running work resumes next startup */ }
            state!.active--; resumeDurableExperience(sessions);
          }
        })();
      }
      if (state!.active < 2) {
        const next = sessions.store.db.prepare("SELECT MIN(json_extract(data,'$.nextAttemptAt')) AS due FROM records WHERE bucket=? AND json_extract(data,'$.state')='queued'").get(bucket);
        if (typeof next?.due === 'number') {
          state!.timer = setTimeout(() => resumeDurableExperience(sessions), Math.max(1000, next.due - Date.now()));
          state!.timer.unref();
        }
      }
    } catch { /* A closed store cannot delay or reopen the delivered run. */ }
  });
}

export function queueDurableExperience(sessions: Sessions, runId: string): void {
  try {
    const record = sessions.store.get<RunRecord>('run', runId);
    if (!record || record.run.phase !== 'terminal' || sessions.store.get(bucket, runId)) return;
    sessions.store.put(bucket, runId, { runId, state: 'queued', queuedAt: now() } satisfies CaptureWork);
    resumeDurableExperience(sessions);
  } catch { /* Learning is best effort; authoritative delivery is unchanged. */ }
}

// The production Durable observer owns persistence and replay. This gate only bounds its model work.
const captureSlots = new WeakMap<Sessions['store'], { active: number }>();
export async function withBackgroundCapture<T>(sessions: Pick<Sessions, 'store'>, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let slots = captureSlots.get(sessions.store);
  if (!slots) { slots = { active: 0 }; captureSlots.set(sessions.store, slots); }
  while (slots.active >= 2 || foregroundBusy(sessions)) await delay(1000, undefined, { signal });
  signal?.throwIfAborted();
  slots.active++;
  try { return await work(); } finally { slots.active--; }
}
