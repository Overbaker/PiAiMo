// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CodemodeAttempt, CodemodeCallRecord, HostApi, HostContext, JsonValue } from '@aimo/host-api';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { CodemodeCalls } from './documents.js';
import { callContext, digest } from './types.js';
import type { InnerContext } from './types.js';

export function journalValue(value: JsonValue): JsonValue {
  const json = JSON.stringify(value);
  const encoder = new TextEncoder();
  if (encoder.encode(json).length <= 4096) return value;
  let text = json.slice(0, 4000);
  while (encoder.encode(JSON.stringify(`${text}\n[truncated]`)).length > 4096) text = text.slice(0, -1);
  return `${text}\n[truncated]`;
}

export class CallJournal {
  readonly context: InnerContext;
  private reservations: Promise<unknown> = Promise.resolve();
  constructor(readonly api: ToolExecutionApi, context: InnerContext) {
    this.context = callContext(context, undefined);
  }

  async start(code: string): Promise<boolean> {
    const scriptDigest = await digest(code);
    return this.api.commit(async tx => {
      const document = await tx.doc(CodemodeCalls, this.api.conversationId);
      if (Object.hasOwn(document.calls, this.api.callId)) return false;
      document.calls = { ...document.calls, [this.api.callId]: {
        callId: this.api.callId, scriptDigest, state: 'started', attempts: [],
        journalPath: `/scratch/codemode/${encodeURIComponent(this.api.callId)}.journal.json`,
      } };
      return true;
    }, this.context);
  }

  reserve(tool: CodemodeAttempt['tool'], args: unknown): Promise<CodemodeAttempt> {
    const reserved = this.reservations.then(async () => {
      const argumentDigest = await digest(args);
      return this.api.commit(async tx => {
        const document = await tx.doc(CodemodeCalls, this.api.conversationId);
        const record = document.calls[this.api.callId]!;
        const ordinal = record.attempts.length + 1;
        const attempt: CodemodeAttempt = {
          ordinal, tool, argumentDigest, callId: `${this.api.callId}#${ordinal}`,
          state: ordinal > 64 ? 'rejected' : 'queued',
          ...(ordinal > 64 ? { error: 'limit: at most 64 inner call attempts' } : {}),
        };
        record.attempts.push(attempt);
        return attempt;
      }, this.context);
    });
    this.reservations = reserved.catch(() => {});
    return reserved;
  }

  async update(ordinal: number, fields: Partial<CodemodeAttempt>): Promise<void> {
    await this.api.commit(async tx => {
      const document = await tx.doc(CodemodeCalls, this.api.conversationId);
      Object.assign(document.calls[this.api.callId]!.attempts[ordinal - 1]!, fields);
    }, this.context);
  }

  async record(): Promise<CodemodeCallRecord> {
    const document = await this.api.snapshot(CodemodeCalls, this.api.conversationId, this.context);
    return structuredClone(document!.calls[this.api.callId]!);
  }

  async settle(host: HostApi, context: HostContext | undefined, state: CodemodeCallRecord['state'], outputPath?: string): Promise<CodemodeCallRecord> {
    const record = await this.record();
    for (const attempt of record.attempts) {
      if (context && attempt.identityKey && !attempt.executionId) {
        const found = await host.executions.byIdentity(context, attempt.identityKey);
        if (!found.ok) throw new Error(found.error.message);
        if (found.value) attempt.executionId = found.value.executionId;
      }
      if (attempt.state === 'queued' || attempt.state === 'running') {
        attempt.state = 'cancelled';
      }
    }
    await this.api.commit(async tx => {
      const document = await tx.doc(CodemodeCalls, this.api.conversationId);
      const call = document.calls[this.api.callId]!;
      for (const attempt of record.attempts) {
        const current = call.attempts[attempt.ordinal - 1]!;
        if (attempt.executionId) current.executionId = attempt.executionId;
        if (current.state === 'queued' || current.state === 'running') current.state = 'cancelled';
      }
      call.state = state;
      if (outputPath !== undefined) call.outputPath = outputPath;
    }, this.context);
    return this.record();
  }
}

export function journalSummary(record: CodemodeCallRecord) {
  const counts: Record<CodemodeAttempt['state'], number> = {
    queued: 0, running: 0, ok: 0, error: 0, cancelled: 0, rejected: 0,
  };
  for (const attempt of record.attempts) counts[attempt.state] += 1;
  const summary = {
    state: record.state, counts,
    lastAttempts: record.attempts.slice(-20).map(({ ordinal, tool, state, error }) => ({
      ordinal, tool, state, ...(error ? { error: error.slice(0, 120), errorTruncated: error.length > 120 } : {}),
    })),
    attemptsOmitted: Math.max(0, record.attempts.length - 20),
    diagnosticsOmitted: true,
    executions: record.attempts.filter(attempt => attempt.executionId !== undefined)
      .map(({ ordinal, identityKey, executionId }) => ({ ordinal, identityKey, executionId })),
    executionsOmitted: 0,
    journalPath: record.journalPath,
  };
  while (JSON.stringify(summary).length > 2000 && (summary.lastAttempts.length || summary.executions.length)) {
    if (summary.lastAttempts.length && JSON.stringify(summary.lastAttempts).length >= JSON.stringify(summary.executions).length) {
      summary.lastAttempts.shift();
      summary.attemptsOmitted++;
    } else {
      summary.executions.shift();
      summary.executionsOmitted++;
    }
  }
  return summary;
}
