// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DurableModels, ResolvedModelRole, ModelResolution } from '../models.js';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { AgentDoc, LiveDoc, configure, defineDoc, type ConversationId, type ConversationInit, type Harness, type JsonObject, type Cursor } from '@earendil-works/pi-durable';
import type { HostContext, HostSnapshot, ScopeResult, JsonValue, UnresolvedDocument } from '@aimo/host-api';
import { HOST_PAGE_ROOT } from '@aimo/host-api';
import { RuntimeQuestions } from './interactions.js';
import { RuntimeIdentity, RuntimeStatus, RuntimeLinks, RuntimeModelRoles } from './documents.js';
import { createDurableProjectionSource } from './projection.js';

type Stored<T> = T extends null | string | number | boolean | undefined ? T
  : T extends (infer I)[] ? Stored<I>[] : { [K in keyof T]: Stored<T[K]> };
const doc = <T extends JsonObject>(kind: string, initial: () => T) => defineDoc<T>({ checkpointWhen: () => false, kind, version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial });
const Snapshot = doc<Stored<HostSnapshot['document']> & { changes?: { added: string[]; removed: string[]; replaced: string[] } }>('aimo.snapshot',
  () => ({ snapshotId: '', contentHash: '', schemaVersion: 1, catalogs: [], completeness: 'partial' }));
const HostSnapshotDoc = doc<{ value: Stored<HostSnapshot> | null }>('aimo.host_snapshot', () => ({ value: null }));
const Prompt = doc<JsonObject>('aimo.prompt_context', () => ({}));
const Scope = doc<Stored<ScopeResult>>('aimo.scope', () => ({ revision: 0, entries: [] }));
const Unresolved = doc<JsonObject>('aimo.unresolved', () => ({ executions: [] }));
const Created = doc<JsonObject>('aimo.created_targets', () => ({ targets: [] }));

export function durableConversationId(id: string): ConversationId {
  if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error('Invalid Durable conversation id.');
  return Number(id) as ConversationId;
}

export async function runtimeConversationBusy(harness: Harness, id: string): Promise<boolean> {
  return !!(await harness.snapshot(LiveDoc, durableConversationId(id), BACKGROUND_CONTEXT))?.run;
}

export class RuntimeConversations {
  constructor(private readonly harness: Harness, private readonly resolve: (logicalId: string) => ConversationId,
    private readonly writeContext: (context: HostContext) => typeof BACKGROUND_CONTEXT = () => BACKGROUND_CONTEXT) {}

  initialize(input: { context: HostContext; snapshot: HostSnapshot; scope: ScopeResult; formalSpecs: boolean; projectName: string;
    unresolved?: UnresolvedDocument;
    skillBundle?: { bundleHash: string; skills: { name: string; description: string; path: string }[] };
    modelRoles?: Record<string, ModelResolution>;
    parent: Pick<ResolvedModelRole, 'model' | 'thinkingLevel'> }): ConversationInit {
    return async (tx, id) => {
      Object.assign(await tx.doc(RuntimeIdentity, id), input.context);
      await tx.doc(RuntimeStatus, id);
      await configure(tx, id, input.parent);
      if (input.modelRoles) (await tx.doc(RuntimeModelRoles, id)).roles = JSON.parse(JSON.stringify(input.modelRoles));
      (await tx.doc(HostSnapshotDoc, id)).value = JSON.parse(JSON.stringify(input.snapshot));
      Object.assign(await tx.doc(Snapshot, id), JSON.parse(JSON.stringify(input.snapshot.document)));
      Object.assign(await tx.doc(Scope, id), input.scope);
      const prompt = await tx.doc(Prompt, id);
      Object.assign(prompt, this.prompt(input.snapshot, input.projectName, input.formalSpecs));
      if (input.skillBundle) prompt.skillBundle = JSON.parse(JSON.stringify(input.skillBundle));
      Object.assign(await tx.doc(Unresolved, id), JSON.parse(JSON.stringify(input.unresolved ?? { executions: [] })));
      await tx.doc(Created, id);
    };
  }

  async ensureModelRoles(durableId: string, configuration: DurableModels): Promise<void> {
    const id = durableConversationId(durableId);
    const stored = await this.harness.snapshot(RuntimeModelRoles, id, BACKGROUND_CONTEXT);
    if (stored?.roles?.parent && stored.roles.compaction) return;
    const agent = await this.harness.snapshot(AgentDoc, id, BACKGROUND_CONTEXT);
    const parent = agent?.model;
    const model = parent && configuration.models.getModel(parent.provider, parent.modelId);
    if (!parent || !model || !model.input.includes('text') || !Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1
      || !await configuration.models.checkAuth(parent.provider, { signal: AbortSignal.timeout(30_000) })) throw new Error('Persisted parent model is unavailable; it cannot fall back to another role.');
    const roles = Object.fromEntries(Object.values(configuration.roles).map(({ role, provider, id, configRevision }) => [role, { role, provider, id, configRevision }]));
    roles.parent = { role: 'parent', provider: parent.provider, id: model.id, configRevision: configuration.configRevision };
    await this.harness.commit(async tx => {
      const document = await tx.doc(RuntimeModelRoles, id);
      document.roles = { ...roles, ...document.roles };
    }, BACKGROUND_CONTEXT);
  }

  async admissions(): Promise<{ durableId: string; context: HostContext }[]> {
    return this.harness.commit(async tx => {
      const admissions: { durableId: string; context: HostContext }[] = [];
      let cursor: Cursor | undefined;
      do {
        const page = await tx.scanConversations({}, 100, cursor);
        for (const conversation of page.items) {
          if (conversation.owner) continue;
          const identity = await tx.doc(RuntimeIdentity, conversation.id);
          if (identity.conversationId && identity.principalId) admissions.push({ durableId: String(conversation.id), context: { ...identity } });
        }
        cursor = page.next;
      } while (cursor !== undefined);
      return admissions;
    }, BACKGROUND_CONTEXT);
  }

  async context(id: string): Promise<HostContext> {
    const identity = await this.harness.snapshot(RuntimeIdentity, durableConversationId(id), BACKGROUND_CONTEXT);
    if (!identity?.conversationId || !identity.principalId) throw new Error('Durable conversation identity is missing.');
    return { ...identity };
  }

  async snapshot(context: HostContext): Promise<HostSnapshot | undefined> {
    return (await this.harness.snapshot(HostSnapshotDoc, this.resolve(context.conversationId), BACKGROUND_CONTEXT))?.value ?? undefined;
  }

  async replaceSnapshot(context: HostContext, value: HostSnapshot): Promise<void> {
    const commitContext = this.writeContext(context);
    await this.harness.commit(async tx => {
      const id = this.resolve(context.conversationId);
      const stored = await tx.doc(HostSnapshotDoc, id);
      const before = stored.value?.targets ?? [];
      const added = value.targets.filter(target => !before.some(old => old.targetRef === target.targetRef));
      const location = (target: HostSnapshot['targets'][number]) => JSON.stringify([target.deviceId, target.host, target.documentId]);
      stored.value = JSON.parse(JSON.stringify(value));
      const snapshot = await tx.doc(Snapshot, id);
      Object.assign(snapshot, JSON.parse(JSON.stringify(value.document)));
      snapshot.changes = { added: added.map(target => target.targetRef),
        removed: before.filter(target => !value.targets.some(current => current.targetRef === target.targetRef)).map(target => target.targetRef),
        replaced: added.filter(target => before.some(old => location(old) === location(target))).map(target => target.targetRef) };
      const prompt = await tx.doc(Prompt, id);
      const workspace = prompt.workspace as { projectName?: string; formalSpecs?: boolean } | undefined;
      Object.assign(prompt, this.prompt(value, workspace?.projectName ?? context.projectId, workspace?.formalSpecs ?? false));
    }, commitContext);
  }

  async unresolved(context: HostContext, document: UnresolvedDocument): Promise<void> {
    const commitContext = this.writeContext(context);
    await this.harness.commit(async tx => {
      Object.assign(await tx.doc(Unresolved, this.resolve(context.conversationId)), JSON.parse(JSON.stringify(document)));
    }, commitContext);
  }

  async sync(context: HostContext, data: { scope: ScopeResult; unresolved?: JsonValue; createdTargets: JsonValue }): Promise<void> {
    const commitContext = this.writeContext(context);
    await this.harness.commit(async tx => {
      const id = this.resolve(context.conversationId);
      const scope = await tx.doc(Scope, id);
      delete scope.decisionSource;
      Object.assign(scope, data.scope);
      if (data.unresolved !== undefined) Object.assign(await tx.doc(Unresolved, id), JSON.parse(JSON.stringify(data.unresolved)));
      Object.assign(await tx.doc(Created, id), JSON.parse(JSON.stringify(data.createdTargets)));
    }, commitContext);
  }

  projection(id: string) {
    const conversationId = durableConversationId(id);
    return createDurableProjectionSource({ harness: this.harness,
      storage: { scanEntries: (query, limit, cursor) => this.harness.commit(tx => tx.scanEntries(query, limit, cursor), BACKGROUND_CONTEXT) },
      conversationId, context: BACKGROUND_CONTEXT, documents: {
        'aimo.status': RuntimeStatus, 'aimo.execution_links': RuntimeLinks, 'aimo.snapshot': Snapshot, 'pi.live': LiveDoc, 'aimo.questions': RuntimeQuestions,
      } });
  }

  async formalSpecs(context: HostContext): Promise<boolean> {
    const prompt = await this.harness.snapshot(Prompt, this.resolve(context.conversationId), BACKGROUND_CONTEXT);
    return (prompt?.workspace as { formalSpecs?: boolean } | undefined)?.formalSpecs ?? false;
  }

  async cancellation(context: HostContext, states: Record<string, { cancelState: 'requested' | 'already_settled' }>): Promise<void> {
    const commitContext = this.writeContext(context);
    await this.harness.commit(async tx => {
      const links = await tx.doc(RuntimeLinks, this.resolve(context.conversationId));
      for (const [id, state] of Object.entries(states)) if (links.links[id]) links.links[id]!.cancelState = state.cancelState;
    }, commitContext);
  }

  async accepting(context: HostContext): Promise<boolean> {
    const status = await this.harness.snapshot(RuntimeStatus, this.resolve(context.conversationId), BACKGROUND_CONTEXT);
    return !!status && !['stopping', 'stopped', 'delivered'].includes(status.state);
  }

  private prompt(snapshot: HostSnapshot, projectName: string, formalSpecs: boolean): JsonObject {
    return JSON.parse(JSON.stringify({ workspace: { projectName, cwd: '/project', formalSpecs },
      snapshotId: snapshot.document.snapshotId, targets: snapshot.targets, operationIndex: snapshot.operationIndex,
      offlineDeviceIds: snapshot.offlineDeviceIds, snapshotPagePaths: snapshot.pages.map(page => page.path),
      pageRoot: HOST_PAGE_ROOT })) as JsonObject;
  }
}
