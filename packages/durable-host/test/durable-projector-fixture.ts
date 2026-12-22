// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { EntryRecord, JsonObject } from '@earendil-works/pi-durable';
import type { StatusDocument } from '@aimo/host-api';
import { assertContract, type ProductEvent } from '@aimo/contracts';
import assert from 'node:assert/strict';
import { TestProjectionStorage as Store } from './projection-storage.js';
import { DurableProjector, ProjectionEventStore, type ProjectionMapping, type ProjectionSource,
  type RuntimeProjectionState, type CompletedProjectionMessage } from '../src/projection/projector.js';
import type { ProjectionDocumentKind } from '../src/runtime/projection.js';

export const conversationId = 'projection-conversation';
export const timestamp = Date.parse('2026-10-07T00:00:00.000Z');
export function validateFutureProjectionContract(event: ProductEvent): void {
  const base = structuredClone(event);
  if (base.type === 'message.completed') {
    const message = base.payload as CompletedProjectionMessage;
    if (message.aborted !== undefined) assert.equal(typeof message.aborted, 'boolean');
    delete message.aborted;
  } else if (base.type === 'conversation.runtime') {
    const state = base.payload as RuntimeProjectionState;
    if (state.status != null) {
      assert.ok(['idle', 'answering', 'waiting_input', 'stopping', 'stopped', 'delivered'].includes(state.status.state));
      for (const field of ['revision', 'stopRevision', 'runningExecutions'] as const) {
        assert.ok(Number.isSafeInteger(state.status[field]) && state.status[field] >= 0);
      }
    }
    delete state.status;
  }
  assertContract('ProductEvent', base);
}
export function projectionFixture(retainedEvents = 20_000) {
  const directory = mkdtempSync(join(process.cwd(), '.durable-projector-'));
  let store = new Store(directory, true, undefined, retainedEvents);
  let eventStore = new ProjectionEventStore(store, validateFutureProjectionContract);
  let fail = false;
  let wake: (() => Promise<void>) | undefined;
  const documents: Record<ProjectionDocumentKind, JsonObject | undefined> = {
    'aimo.status': undefined, 'aimo.execution_links': undefined, 'aimo.snapshot': undefined, 'pi.live': undefined, 'aimo.questions': undefined,
  };
  const entries: EntryRecord[] = [];
  const scans: number[] = [];
  const source: ProjectionSource = {
    async entries(after) { scans.push(after); return structuredClone(entries.filter(entry => entry.id > after).reverse()); },
    async documents() { return structuredClone(documents); },
    async watch(callback) { wake = callback; return async () => { wake = undefined; }; },
  };
  const mapping: ProjectionMapping = {
    runtime(status) {
      if (fail) throw new Error('injected before projection commit');
      return { conversationId, runtime: 'durable-1', frozen: false, status: status as unknown as StatusDocument ?? null };
    },
    snapshot(document) {
      return { snapshotId: document.snapshotId as string, contentHash: document.contentHash as string,
        changes: { added: [], removed: [], replaced: [] } };
    },
  };
  let projector = new DurableProjector(conversationId, source, eventStore, mapping, () => timestamp);
  return {
    directory, documents, entries, scans, source, mapping,
    get store() { return store; }, get eventStore() { return eventStore; }, get projector() { return projector; },
    set failure(value: boolean) { fail = value; },
    async wake() { await wake?.(); },
    async restart() {
      await projector.stop(); store.close(); store = new Store(directory, false, undefined, retainedEvents);
      eventStore = new ProjectionEventStore(store, validateFutureProjectionContract);
      projector = new DurableProjector(conversationId, source, eventStore, mapping, () => timestamp);
    },
    async close() { await projector.stop(); store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
