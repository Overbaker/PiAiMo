// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { conversationSnapshotPage, CREATED_TARGETS_PATH, mergeObservedTargets } from '@aimo/host-api';
import { canonicalJson } from '@aimo/contracts';
import type {
  ObservedTarget, CreatedTargetsDocument, ExecutionReceipt, HostContext, HostResult, HostSnapshot,
  ReloadHostInput, ReloadHostResult, ScopeDocument, SnapshotDocument, SnapshotPage, SnapshotService,
  UnresolvedDocument, UnresolvedExecution,
} from '@aimo/host-api';
import type { Store } from '../store.js';
import { buildSnapshot, compareTargets, compareText, type BuiltSnapshot, type SnapshotDiscovery } from './snapshot.js';
import { SnapshotRefreshQueue } from './snapshot-refresh.js';
import { checkTargetIdentity, targetReference, type InstalledTarget } from './target-refs.js';
import { captureCommitFence, commitAfterAwait, type CommitState, type CommitFence } from './commit-after-await.js';

type SnapshotStore = Pick<Store, 'get' | 'put' | 'transaction'>;
type SnapshotAction = 'build' | 'read' | 'refresh' | 'receipt' | 'execute';
export interface SnapshotPersistence {
  read(context: HostContext): Promise<BuiltSnapshot | undefined>;
  pages(context: HostContext, snapshotId: string): Promise<SnapshotPage[] | undefined>;
  write(context: HostContext, snapshot: BuiltSnapshot): Promise<void>;
  unresolved(context: HostContext, document: UnresolvedDocument): Promise<void>;
}
export interface SnapshotDependencies {
  /** Returns authorized devices and bounded observations without waiting for offline devices. */
  discover(context: HostContext): Promise<SnapshotDiscovery>;
  authorize(context: HostContext, action: SnapshotAction, target?: ObservedTarget): Promise<HostResult<void>>;
  authorizeCommit(context: HostContext): HostResult<void>;
  commitState?(context: HostContext): HostResult<CommitState>;
  scope(context: HostContext): Promise<ScopeDocument>;
  /** Resolves the exact target from transport state without discovery or name fallback. */
  deviceOnline?(context: HostContext, deviceId: string): Promise<boolean>;
  installed(context: HostContext, target: ObservedTarget): Promise<InstalledTarget | undefined>;
  /** Reads only receipts belonging to this conversation, after ledger authorization. */
  receipt(context: HostContext, executionId: string, receiptId: string): Promise<ExecutionReceipt | undefined>;
  unresolved(context: HostContext, targetRefs: string[]): Promise<UnresolvedExecution[]>;
  visible(context: HostContext, execution: UnresolvedExecution): Promise<boolean>;
}

const queues = new WeakMap<SnapshotStore, SnapshotRefreshQueue>();
const ok = <T>(value: T): HostResult<T> => ({ ok: true, value });
const missing = <T>(): HostResult<T> => ({ ok: false, error: { code: 'refresh_failed', message: 'No committed host snapshot is available.' } });

export function snapshotConversationKey(context: HostContext): string {
  return canonicalJson([context.tenant, context.projectId, context.conversationId]);
}

export class ConversationSnapshotService implements SnapshotService {
  readonly #queue: SnapshotRefreshQueue;
  readonly #snapshots: SnapshotPersistence;

  constructor(private readonly store: SnapshotStore, private readonly dependencies: SnapshotDependencies, snapshots?: SnapshotPersistence) {
    let queue = queues.get(store);
    if (!queue) { queue = new SnapshotRefreshQueue(); queues.set(store, queue); }
    this.#queue = queue;
    this.#snapshots = snapshots ?? {
      async read(context) {
        const key = snapshotConversationKey(context);
        const document = store.get<SnapshotDocument>('aimo.snapshot', key);
        return document ? store.get<BuiltSnapshot>('host_snapshot_blob', canonicalJson([key, document.snapshotId])) : undefined;
      },
      async pages(context, snapshotId) {
        return store.get<BuiltSnapshot>('host_snapshot_blob', canonicalJson([snapshotConversationKey(context), snapshotId]))?.pages;
      },
      async write(context, snapshot) {
        store.transaction(() => {
          const key = snapshotConversationKey(context);
          const blobKey = canonicalJson([key, snapshot.document.snapshotId]);
          if (store.get('host_snapshot_blob', blobKey)) throw new Error('Snapshot identifier already exists.');
          store.put('host_snapshot_blob', blobKey, snapshot);
          store.put('aimo.snapshot', key, snapshot.document);
        });
      },
      async unresolved(context, document) { store.put('aimo.unresolved', snapshotConversationKey(context), document); },
    };
  }

  async build(context: HostContext): Promise<HostResult<BuiltSnapshot>> {
    const fence = this.commitFence(context);
    return this.#queue.run(snapshotConversationKey(context), async () => {
      const authorization = await this.dependencies.authorize(context, 'build');
      if (!authorization.ok) return authorization;
      const previous = await this.#snapshots.read(context);
      return previous ? ok(previous) : this.replace(context, fence);
    });
  }

  async withSnapshot<T>(context: HostContext, firstRequest: (snapshot: HostSnapshot) => Promise<T>): Promise<HostResult<T>> {
    const snapshot = await this.build(context);
    return snapshot.ok ? ok(await firstRequest(snapshot.value)) : snapshot;
  }

  async read(context: HostContext): Promise<HostResult<BuiltSnapshot>> {
    const authorization = await this.dependencies.authorize(context, 'read');
    if (!authorization.ok) return authorization;
    const snapshot = await this.#snapshots.read(context);
    return snapshot ? ok(snapshot) : missing();
  }

  async refresh(context: HostContext, _input: ReloadHostInput): Promise<HostResult<ReloadHostResult>> {
    const fence = this.commitFence(context);
    return this.#queue.run(snapshotConversationKey(context), async () => {
      const authorization = await this.dependencies.authorize(context, 'refresh');
      if (!authorization.ok) return authorization;
      const previous = await this.#snapshots.read(context);
      const next = await this.replace(context, fence);
      let snapshot: BuiltSnapshot;
      if (!next.ok) {
        const committed = await this.#snapshots.read(context);
        if (!committed || committed.document.snapshotId === previous?.document.snapshotId) return next;
        snapshot = committed;
      } else snapshot = next.value;
      const before = previous?.targets ?? [];
      const after = snapshot.targets;
      const location = (target: ObservedTarget) => canonicalJson([target.deviceId, target.host, target.documentId]);
      const added = after.filter(target => !before.some(old => old.targetRef === target.targetRef));
      return ok({ snapshotId: snapshot.document.snapshotId, contentHash: snapshot.document.contentHash, changes: {
        added: added.map(target => target.targetRef),
        removed: before.filter(target => !after.some(current => current.targetRef === target.targetRef)).map(target => target.targetRef),
        replaced: added.filter(target => before.some(old => location(old) === location(target))).map(target => target.targetRef),
      } });
    });
  }

  async pages(context: HostContext, snapshotId: string): Promise<HostResult<SnapshotPage[]>> {
    const authorization = await this.dependencies.authorize(context, 'read');
    if (!authorization.ok) return authorization;
    const pages = await this.#snapshots.pages(context, snapshotId);
    return pages ? ok(pages) : missing();
  }

  async observedTargets(context: HostContext): Promise<HostResult<ObservedTarget[]>> {
    const snapshot = await this.read(context);
    if (!snapshot.ok) return snapshot;
    return ok(this.observed(context, snapshot.value));
  }

  async mergeCreatedTargets(context: HostContext, executionId: string, receipt: ExecutionReceipt): Promise<HostResult<CreatedTargetsDocument>> {
    const fence = this.commitFence(context);
    const authorization = await this.dependencies.authorize(context, 'receipt');
    if (!authorization.ok) return authorization;
    const recorded = await this.dependencies.receipt(context, executionId, receipt.receiptId);
    if (!recorded || canonicalJson(recorded) !== canonicalJson(receipt)) {
      return { ok: false, error: { code: 'execution_unknown', message: 'The receipt is not recorded for an execution of this conversation.' } };
    }
    const targets = receipt.createdTargets ?? [];
    if (targets.some(target => target.targetRef !== targetReference(target.deviceId, target.incarnation))) {
      return { ok: false, error: { code: 'target_unknown', message: 'Receipt target reference does not match its incarnation.' } };
    }
    const observed = await this.#snapshots.read(context);
    return commitAfterAwait(fence, () => this.store.transaction(() => {
      const key = snapshotConversationKey(context);
      const current = this.store.get<CreatedTargetsDocument>('aimo.created_targets', key) ?? { targets: [] };
      const incoming = targets.map(target => ({ ...structuredClone(target), executionId, receiptId: receipt.receiptId }));
      const binding = this.store.get<{ targetRef: string; incarnation: string }>('host_execution_target', executionId);
      const updated = binding && observed && this.observed(context, observed).find(target => target.targetRef === binding.targetRef
        && target.incarnation === binding.incarnation);
      if (updated && receipt.outcome === 'succeeded' && receipt.generation !== undefined) {
        incoming.push({ ...updated, generation: receipt.generation, executionId, receiptId: receipt.receiptId });
      }
      const updates = this.store.get<CreatedTargetsDocument>('host_observed_generations', key) ?? { targets: [] };
      const wasObserved = (target: ObservedTarget) => observed?.targets.some(item => item.targetRef === target.targetRef && item.incarnation === target.incarnation) ?? false;
      const document = { targets: mergeObservedTargets(current.targets, incoming.filter(target => !wasObserved(target))).sort(compareTargets) };
      const generations = { targets: mergeObservedTargets(updates.targets, incoming.filter(wasObserved)).sort(compareTargets) };
      this.store.put('aimo.created_targets', key, document);
      this.store.put('host_observed_generations', key, generations);
      return { targets: mergeObservedTargets(document.targets, generations.targets).sort(compareTargets) };
    }), { allowLocked: true });
  }

  async checkTarget(context: HostContext, targetRef: string, write: boolean): Promise<HostResult<ObservedTarget>> {
    const observed = await this.observedTargets(context);
    if (!observed.ok) return observed;
    const target = observed.value.find(target => target.targetRef === targetRef);
    if (!target) return { ok: false, error: { code: 'target_unknown', message: 'The target is not observed. Refresh host context.' } };
    const authorization = await this.dependencies.authorize(context, 'execute', target);
    if (!authorization.ok) return authorization;
    const scope = await this.dependencies.scope(context);
    const role = scope.entries.find(entry => entry.targetRef === targetRef)?.role;
    if (!role || (write && role === 'reference')) {
      return { ok: false, error: { code: 'scope_forbidden', message: 'The current scope does not permit this call.' } };
    }
    if (this.dependencies.deviceOnline && !await this.dependencies.deviceOnline(context, target.deviceId)) {
      return { ok: false, error: { code: 'device_offline', message: 'The target device is offline. Retry when it reconnects.' } };
    }
    const snapshot = (await this.#snapshots.read(context))!;
    const recordedCatalog = snapshot.document.catalogs.find(catalog => catalog.profileKey === target.profileKey);
    const identity = checkTargetIdentity(target, await this.dependencies.installed(context, target),
      recordedCatalog?.catalogHash, write, recordedCatalog?.hashSchemaVersion ?? 1);
    if (!identity.ok) return identity;
    const currentAuthorization = await this.dependencies.authorize(context, 'execute', target);
    if (!currentAuthorization.ok) return currentAuthorization;
    const currentScope = await this.dependencies.scope(context);
    const currentRole = currentScope.entries.find(entry => entry.targetRef === targetRef)?.role;
    if (!currentRole || (write && currentRole === 'reference')) {
      return { ok: false, error: { code: 'scope_forbidden', message: 'The current scope does not permit this call.' } };
    }
    return identity;
  }

  /**
   * Queries and writes a conversation's unresolved document. Calls for one conversation run one after another, so a
   * later call always reads later ledger state and no earlier result is written over it.
   */
  updateUnresolved(context: HostContext): Promise<HostResult<UnresolvedDocument>> {
    const key = snapshotConversationKey(context), previous = this.#unresolvedQueue.get(key) ?? Promise.resolve();
    const run = previous.then(() => this.#updateUnresolved(context));
    const settled = run.then(() => undefined, () => undefined);
    this.#unresolvedQueue.set(key, settled);
    void settled.then(() => { if (this.#unresolvedQueue.get(key) === settled) this.#unresolvedQueue.delete(key); });
    return run;
  }
  readonly #unresolvedQueue = new Map<string, Promise<void>>();
  async #updateUnresolved(context: HostContext): Promise<HostResult<UnresolvedDocument>> {
    const fence = this.commitFence(context);
    const observed = await this.observedTargets(context);
    if (!observed.ok) return observed;
    const refs = new Set(observed.value.map(target => target.targetRef));
    const queried = await this.dependencies.unresolved(context, [...refs]);
    const visible: UnresolvedExecution[] = [];
    for (const execution of queried) {
      if (refs.has(execution.targetRef) && await this.dependencies.visible(context, execution)) visible.push(structuredClone(execution));
    }
    visible.sort((a, b) => compareText(a.executionId, b.executionId));
    const document = { executions: [...new Map(visible.map(execution => [execution.executionId, execution])).values()] };
    const committed = commitAfterAwait(fence, () => this.#snapshots.unresolved(context, document), { allowLocked: true });
    if (!committed.ok) return committed;
    await committed.value;
    return ok(document);
  }

  async contextData(context: HostContext): Promise<HostResult<{
    snapshot: BuiltSnapshot; unresolved: UnresolvedDocument; createdTargets: CreatedTargetsDocument; pages: SnapshotPage[];
  }>> {
    const snapshot = await this.read(context);
    if (!snapshot.ok) return snapshot;
    const unresolved = await this.updateUnresolved(context);
    if (!unresolved.ok) return unresolved;
    const key = snapshotConversationKey(context);
    const created = this.store.get<CreatedTargetsDocument>('aimo.created_targets', key)?.targets ?? [];
    const generations = this.store.get<CreatedTargetsDocument>('host_observed_generations', key)?.targets ?? [];
    const createdTargets = { targets: mergeObservedTargets(created, generations).sort(compareTargets) };
    const scope = await this.dependencies.scope(context);
    return ok({ snapshot: snapshot.value, unresolved: unresolved.value, createdTargets,
      pages: [...snapshot.value.pages,
        { path: '/aimo/conversation/aimo.unresolved.jsonl', content: unresolved.value.executions.map(execution => canonicalJson(execution)).join('\n') + '\n' },
        conversationSnapshotPage({ snapshot: snapshot.value.document, targets: snapshot.value.targets, createdTargets, scope,
          operationIndex: snapshot.value.operationIndex, offlineDeviceIds: snapshot.value.offlineDeviceIds,
          pagePaths: snapshot.value.pages.map(page => page.path) }),
        { path: CREATED_TARGETS_PATH, content: canonicalJson(createdTargets) },
      ] });
  }

  private observed(context: HostContext, snapshot: BuiltSnapshot): ObservedTarget[] {
    const created = this.store.get<CreatedTargetsDocument>('aimo.created_targets', snapshotConversationKey(context))?.targets ?? [];
    const generations = this.store.get<CreatedTargetsDocument>('host_observed_generations', snapshotConversationKey(context))?.targets ?? [];
    return mergeObservedTargets(mergeObservedTargets(snapshot.targets, created), generations).sort(compareTargets);
  }

  private async replace(context: HostContext, fence: CommitFence): Promise<HostResult<BuiltSnapshot>> {
    try {
      const scope = await this.dependencies.scope(context);
      const snapshot = buildSnapshot(await this.dependencies.discover(context), scope.revision);
      const committed = commitAfterAwait(fence, () => {
        const authorization = this.dependencies.authorizeCommit(context);
        if (!authorization.ok) return authorization;
        return this.#snapshots.write(context, snapshot).then(() => ok(structuredClone(snapshot)));
      });
      return committed.ok ? await committed.value : committed;
    } catch {
      return { ok: false, error: { code: 'refresh_failed', message: 'Host snapshot build failed; the previous snapshot is retained.' } };
    }
  }

  private commitFence(context: HostContext) {
    return captureCommitFence(context, { authorize: () => this.dependencies.authorizeCommit(context),
      commitState: this.dependencies.commitState && (() => this.dependencies.commitState!(context)) });
  }
}
