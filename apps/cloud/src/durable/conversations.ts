// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { continuingDesignInput } from '../design-verification/run-scope.js';
import { normalizeTerminalRun } from './runs.js';
import { join } from 'node:path';
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { Conversation, ConversationWorkingSet, CreateConversationRequest, ExtensionProfileUpdate, InputResponseRequest, ResumeRequest, RunIntent, RunReceipt, WorkingSetUpdate } from '@aimo/contracts';
import type { HostContext, HostResult } from '@aimo/host-api';
import type { Actor } from '../auth.js';
import type { ConversationRecord, RunRecord } from '../records.js';
import type { AiMoSessionService } from '../sessions.js';
import { fail, id, now } from '../store.js';
import { DurableAuthorization } from './authorization.js';
import { bindRequestCommitState, sessionCommitState, captureCommitFence, commitAfterAwait, withCommitFence, type CommitFence } from '../host/commit-after-await.js';
import { ConversationRuntimeTable } from './conversations-metadata.js';
import { DurableProjectSettings } from './settings.js';
import type { DurableHttpPorts } from './ports.js';
import type { BackgroundConversationPurpose } from '../conversation-model-port.js';

export function unwrapHost<T>(result: HostResult<T>): T {
  if (result.ok) return result.value;
  const denied = result.error.code === 'unauthorized';
  fail(denied ? 403 : 409, result.error.code, denied ? 'auth' : 'conflict', result.error.message);
}

export class DurableConversations {
  readonly authorization: DurableAuthorization;
  readonly settings: DurableProjectSettings;
  readonly metadata: ConversationRuntimeTable;
  #operations = new Map<string, Promise<unknown>>();

  constructor(readonly service: AiMoSessionService, readonly ports?: DurableHttpPorts) {
    this.authorization = new DurableAuthorization(service.store, service.auth, ports?.tenant);
    this.settings = new DurableProjectSettings(service.store, this.authorization, names => this.requirePorts().composition.validateProfile(names),
      () => this.ports?.defaultProfile?.());
    this.metadata = new ConversationRuntimeTable(service.store);
  }

  requirePorts(): DurableHttpPorts {
    return this.ports ?? fail(503, 'durable_unavailable', 'capability', 'Durable runtime is not configured.');
  }

  authorize(actor: Actor, conversationId: string, mutate = false, administrator = false): HostContext {
    return this.authorizeInternal(actor, conversationId, mutate, administrator, false);
  }

  private authorizeInternal(actor: Actor, conversationId: string, mutate: boolean, administrator: boolean, background: boolean): HostContext {
    const checkPurpose = () => {
      const purpose = this.service.store.get<BackgroundConversationPurpose>('canvas_background_conversation', conversationId);
      if (background ? purpose?.purpose !== 'brief_anchors' : !!purpose) fail(403, 'conversation_forbidden', 'auth', 'Conversation access is not granted.');
    };
    checkPurpose();
    const context = this.authorization.conversation(actor, conversationId, administrator);
    if (mutate) this.metadata.assertMutable(conversationId);
    bindRequestCommitState(context, () => sessionCommitState(this.service, context, actor, () => {
      checkPurpose();
      const fresh = this.authorization.conversation(actor, conversationId, administrator);
      if (mutate) this.metadata.assertMutable(conversationId);
      return { ok: true, value: fresh };
    }));
    return context;
  }

  create(actor: Actor, projectId: string, request: CreateConversationRequest, handoff?: string, fork?: { durableId: string; extensions?: readonly string[] }): Promise<Conversation> {
    return this.createInternal(actor, projectId, request, handoff, fork);
  }

  createBackground(actor: Actor, projectId: string, request: CreateConversationRequest, purpose: BackgroundConversationPurpose): Promise<Conversation> {
    return this.createInternal(actor, projectId, request, undefined, undefined, purpose);
  }

  private async createInternal(actor: Actor, projectId: string, request: CreateConversationRequest, handoff?: string, fork?: { durableId: string; extensions?: readonly string[] }, background?: BackgroundConversationPurpose): Promise<Conversation> {
    this.authorization.project(actor, projectId);
    if (background) {
      const area = this.service.store.get<{ projectId: string }>('canvas_task_area', background.areaId);
      if (background.purpose !== 'brief_anchors' || area?.projectId !== projectId) fail(403, 'conversation_forbidden', 'auth', 'Conversation access is not granted.');
    }
    assertContract('CreateConversationRequest', request);
    const settings = this.settings.read(projectId);
    const runtime = request.runtime ?? 'durable-1';
    if (runtime !== 'durable-1') fail(410, 'runtime_unsupported', 'capability', 'New conversations require the Durable runtime.');
    const ports = this.requirePorts();
    if (request.selectedTarget) {
      const context = this.authorization.project(actor, projectId);
      this.service.auth.useDevice(context.principalId, request.selectedTarget.deviceId, projectId);
    }
    const project = this.service.services.project(actor, projectId);
    const conversationId = id();
    const timestamp = now();
    const record: ConversationRecord = { principalId: actor.kind === 'user' ? actor.principalId : undefined,
      summary: { conversationId, projectId, title: request.title, createdAt: timestamp, updatedAt: timestamp },
      agentId: id(), transcriptPath: join(this.service.store.directory, 'transcripts', conversationId + '.jsonl'),
      ...(request.selectedTarget ? { selectedTarget: request.selectedTarget } : {}) };
    this.service.store.transaction(() => {
      this.service.store.admit();
      this.service.store.put('conversation', conversationId, record);
      if (background) this.service.store.put('canvas_background_conversation', conversationId, { conversationId, projectId, ...background });
      this.metadata.insert(conversationId, { runtime, frozen: false, ...(handoff === undefined ? {} : { handoff }) });
    });
    let compositionStarted = false;
    let cleanupFence: CommitFence | undefined;
    try {
      const context = this.authorizeInternal(actor, conversationId, false, false, !!background);
      const fence = captureCommitFence(context);
      cleanupFence = fence;
      const snapshot = unwrapHost(await ports.snapshot.build(context));
      this.authorization.conversation(actor, conversationId);
      compositionStarted = true;
      const durableId = await unwrapHost(commitAfterAwait(fence, () => withCommitFence(fence, () => ports.composition.create({ context, snapshot, formalSpecs: project.settings?.formalSpecs ?? false,
        projectName: project.name, extensions: settings.profile?.extensions, ...(handoff === undefined ? {} : { handoff }), ...(fork ? { fork } : {}) }))));
      unwrapHost(commitAfterAwait(fence, () => this.service.store.transaction(() => {
        this.authorization.conversation(actor, conversationId);
        this.metadata.complete(conversationId, durableId);
      })));
      return this.readInternal(actor, conversationId, !!background);
    } catch (error) {
      if (!compositionStarted && cleanupFence) commitAfterAwait(cleanupFence, () => this.metadata.removePending(conversationId));
      throw error;
    }
  }

  read(actor: Actor, conversationId: string): Promise<Conversation> { return this.readInternal(actor, conversationId, false); }

  private async readInternal(actor: Actor, conversationId: string, background: boolean): Promise<Conversation> {
    const context = this.authorizeInternal(actor, conversationId, false, false, background);
    const metadata = this.metadata.read(conversationId);
    const record = this.service.store.require<ConversationRecord>('conversation', conversationId);
    if (metadata.runtime === 'legacy-0.85' && !metadata.frozen) return { ...this.service.conversation(actor, conversationId), runtime: metadata.runtime, frozen: false };
    if (metadata.runtime === 'legacy-0.85') {
      const currentRun = this.service.store.all<RunRecord>('run').filter(run => run.run.conversationId === conversationId).at(-1)?.run ?? null;
      return assertContract('Conversation', { ...record.summary, runtime: metadata.runtime, frozen: true,
        messages: this.service.pi.history(record.transcriptPath), currentRun, eventCursor: this.service.store.cursor(conversationId) });
    }
    const ports = this.requirePorts();
    const durableId = this.durableId(conversationId);
    const profile = await ports.composition.profile(durableId);
    const view = await ports.runtimeStart.read(context, durableId);
    this.authorizeInternal(actor, conversationId, false, false, background);
    return assertContract('Conversation', { ...record.summary, runtime: metadata.runtime, frozen: metadata.frozen,
      extensions: profile.extensions, extensionsRevision: profile.revision, ...view,
      ...('currentRun' in view ? { currentRun: normalizeTerminalRun((view as { currentRun?: RunRecord['run'] | null }).currentRun) } : {}),
      ...(record.selectedTarget ? { selectedTarget: record.selectedTarget } : {}) });
  }

  async configure(actor: Actor, conversationId: string, request: ExtensionProfileUpdate) {
    return this.exclusive(conversationId, async () => {
      const context = this.authorize(actor, conversationId, true, true);
      const fence = captureCommitFence(context);
      assertContract('ExtensionProfileUpdate', request);
      const ports = this.requirePorts();
      try { ports.composition.validateProfile(request.extensions); }
      catch { fail(400, 'extension_profile_invalid', 'validation', 'Extension profile contains an unknown or unapproved extension.'); }
      try {
        const profile = await withCommitFence(fence, () => ports.composition.configure(this.durableId(conversationId), request));
        return { conversationId, ...profile };
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        if (code === 'extension_profile_conflict' || code === 'extension_busy') fail(409, code, 'conflict', 'Conversation extension profile changed or has pending tools.');
        throw error;
      }
    });
  }

  async submit(actor: Actor, conversationId: string, request: RunIntent): Promise<RunReceipt> {
    return this.submitInternal(actor, conversationId, request, false);
  }

  submitBackground(actor: Actor, conversationId: string, request: RunIntent): Promise<RunReceipt> {
    return this.submitInternal(actor, conversationId, request, true);
  }

  private submitInternal(actor: Actor, conversationId: string, request: RunIntent, background: boolean): Promise<RunReceipt> {
    return this.exclusive(conversationId, async () => {
      const context = this.authorizeInternal(actor, conversationId, true, false, background);
      const fence = captureCommitFence(context);
      return withCommitFence(fence, () => this.requirePorts().runtimeStart.start(context, this.durableId(conversationId), request));
    });
  }

  updateWorkingSet(actor: Actor, conversationId: string, change: WorkingSetUpdate): ConversationWorkingSet {
    this.authorize(actor, conversationId, true);
    this.durableId(conversationId);
    // Use the same storage and entry authorization as getWorkingSet and host scope admission.
    // A manual edit changes future dispatches; it must not resume legacy waits or rewrite admitted work.
    return this.service.services.workingSets(actor, conversationId).update(change);
  }

  async refresh(actor: Actor, conversationId: string, reason: string) {
    return this.exclusive(conversationId, async () => {
      const context = this.authorize(actor, conversationId, true);
      this.durableId(conversationId);
      return unwrapHost(await this.requirePorts().snapshotRefresh(context, { reason }));
    });
  }

  async answer(actor: Actor, runId: string, input: InputResponseRequest): Promise<RunReceipt> {
    assertContract('InputResponseRequest', input);
    return this.runRequest(actor, runId, 'answer', input.clientRequestId, input, async (context, durableId) => {
      const runtime = this.requirePorts().runtimeStart;
      if (!runtime.answer) fail(503, 'durable_answer_unavailable', 'capability', 'Durable question answers are not configured.');
      return runtime.answer(context, durableId, input);
    });
  }

  async resume(actor: Actor, runId: string, input: ResumeRequest): Promise<RunReceipt> {
    assertContract('ResumeRequest', input);
    return this.runRequest(actor, runId, 'resume', input.resumeRequestId, input, async (context, durableId) => {
      const record = this.service.services.getRun(actor, runId);
      if (actor.kind !== 'user' || actor.principalId !== record.principalId) fail(403, 'run_initiator_required', 'auth', 'Only the task initiator can continue this task.');
      if (record.run.revision !== input.expectedRunRevision || !['interrupted', 'recovery_required'].includes(record.run.phase)) {
        fail(409, 'resume_conflict', 'conflict', 'Task cannot resume at this revision.', { currentRevision: record.run.revision });
      }
      if (record.run.inputRequest?.status === 'open' && record.run.inputRequest.blocking !== false) fail(409, 'input_required', 'conflict', 'Answer the existing input request before resuming.');
      const board = this.service.board(actor, record.run.frozenInput.boardId);
      return this.requirePorts().runtimeStart.start(context, durableId, { ...continuingDesignInput(record.run.frozenInput),
        clientRequestId: `resume:${runId}:${input.resumeRequestId}`, previousRunId: runId, expectedBoardRevision: board.revision,
        intent: 'Continue the existing task from committed conversation state without repeating completed work.' });
    });
  }

  private runRequest(actor: Actor, runId: string, kind: string, requestId: string, input: unknown,
    work: (context: HostContext, durableId: string) => Promise<RunReceipt>): Promise<RunReceipt> {
    const record = this.service.services.getRun(actor, runId);
    return this.exclusive(record.run.conversationId, async () => {
      const context = this.authorize(actor, record.run.conversationId, true);
      const fence = captureCommitFence(context);
      const key = canonicalJson([record.run.conversationId, runId, kind, requestId]);
      const digest = canonicalJson(input);
      const old = this.service.store.get<{ digest: string; receipt: RunReceipt }>('durable_model_request', key);
      if (old) {
        if (old.digest !== digest) fail(409, 'request_conflict', 'conflict', 'Request identity was reused with different input.');
        return old.receipt;
      }
      const receipt = await withCommitFence(fence, () => work(context, this.durableId(record.run.conversationId)));
      const completionFence = kind === 'answer' ? captureCommitFence(this.authorize(actor, record.run.conversationId, true)) : fence;
      unwrapHost(commitAfterAwait(completionFence, () => this.service.store.put('durable_model_request', key, { digest, receipt })));
      return receipt;
    });
  }

  async stop(actor: Actor, conversationId: string): Promise<void> {
    return this.exclusive(conversationId, async () => {
      const context = this.authorize(actor, conversationId, true);
      await this.requirePorts().runtimeStart.stop(context, this.durableId(conversationId));
    });
  }

  async reset(actor: Actor, conversationId: string, handoff?: string): Promise<void> {
    return this.exclusive(conversationId, async () => {
      const context = this.authorize(actor, conversationId, true);
      const fence = captureCommitFence(context);
      await withCommitFence(fence, () => this.requirePorts().composition.reset(this.durableId(conversationId), handoff));
    });
  }

  async branch(actor: Actor, conversationId: string, title: string, handoff: boolean): Promise<Conversation> {
    return this.exclusive(conversationId, async () => {
      this.authorize(actor, conversationId, !handoff);
      const source = await this.read(actor, conversationId);
      this.authorize(actor, conversationId, !handoff);
      const note = JSON.stringify({ kind: handoff ? 'frozen-handoff' : 'conversation-fork', sourceConversationId: conversationId,
        title: source.title, messages: source.messages.map(message => ({ role: message.role, text: message.text ?? '' })) });
      return this.create(actor, source.projectId, { title, runtime: 'durable-1' }, handoff ? note : undefined,
        handoff ? undefined : { durableId: this.durableId(conversationId), extensions: source.extensions });
    });
  }

  durableId(conversationId: string): string {
    const metadata = this.metadata.read(conversationId);
    if (metadata.runtime !== 'durable-1') fail(409, 'durable_required', 'conflict', 'This operation requires a Durable conversation.');
    return metadata.durableId ?? fail(503, 'durable_unavailable', 'capability', 'Conversation admission is incomplete.');
  }

  exclusive<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
    const pending = this.#operations.get(conversationId) ?? Promise.resolve();
    const result = pending.catch(() => {}).then(operation);
    this.#operations.set(conversationId, result);
    void result.finally(() => { if (this.#operations.get(conversationId) === result) this.#operations.delete(conversationId); }).catch(() => {});
    return result;
  }
}
