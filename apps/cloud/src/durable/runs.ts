// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { freezeWorkerConfig } from './worker-models.js';
import { deliveryPolicy, withDeliveryPolicy } from './delivery-policy.js';
import { localAgents } from '../local-agent/service.js';
import { projectFolders } from '../project-folders/service.js';
import { runtimeConversationBusy } from '@aimo/durable-host';
import { assertContract, canonicalJson, type Conversation, type InputResponseRequest, type RunIntent, type RunReceipt, type Message } from '@aimo/contracts';
import type { HostContext, StatusDocument } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import type { RunRecord } from '../records.js';
import type { AiMoSessionService } from '../sessions.js';
import type { AgentAuthor } from '../canvas-agent-actions.js';
import { bytesHash, CloudError, fail, id, now } from '../store.js';
import { constraintOutputs } from '../anchor-entities.js';
import { handleSnapshotReloadCommand } from '../host/snapshot-refresh.js';
import type { startDurableRuntime } from './runtime.js';
import { serviceActor } from './snapshot-adapter.js';
import { unwrapHost } from './conversations.js';
import type { ProjectionEventDraft } from './projector-store.js';
import { captureCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import { projectQuestionIdentities, projectedOptionId, type ProjectedQuestionIdentity } from './question-ids.js';
import { authorizeRunInput, prepareRunInput, userInputProjectionKey, type PreparedRunInput } from './run-inputs.js';
import { activeDesignAcquisition, designAcquisitionKey } from '../design-verification/acquisition.js';
import { resolveApprovalMode } from '../approval-mode.js';
import { contextEconomy, cooperationEconomy, recordDiagnostic } from '../workflow-metrics.js';
import type { FastCanvasRuntime } from './fast-canvas-runtime.js';

export type CloudExecutionRuntime = Awaited<ReturnType<typeof startDurableRuntime>>;
export class DurableRuns {
  constructor(private readonly sessions: CloudServices, private readonly runtime: CloudExecutionRuntime,
    private readonly observe?: (context: HostContext, durableId: string, runId: string) => Promise<unknown>, private readonly canvas?: AiMoSessionService,
    private readonly workerCatalog?: () => import('@aimo/contracts').WorkerModelCatalog, private readonly fastCanvas?: Pick<FastCanvasRuntime, 'preflight' | 'busy' | 'schedule'> & Partial<Pick<FastCanvasRuntime, 'isCommand'>>) {}

  /**
   * Scope for a task that never chose one: a follow-up inherits the active run's frozen scope; a new run uses the
   * project's default authorized folder. The default is only a convenience, so it is skipped for canvas commands,
   * /reload and explicit host targets, and an unusable default (offline, timed out, grant changed) leaves the run in the cloud.
   */
  private async implicitScope(context: HostContext, durableId: string, input: RunIntent, active: RunRecord | undefined, reloadCommand: boolean) {
    const validate = (scope: NonNullable<RunIntent['executionContext']>) => localAgents(this.sessions).validateExecutionContext(serviceActor(context), context.projectId, scope);
    if (active && await runtimeConversationBusy(this.runtime.harness, durableId)) {
      const frozen = active.run.frozenInput.executionContext;
      return frozen ? { executionContext: frozen, localTools: await validate(frozen) } : undefined;
    }
    if (reloadCommand || input.selectedTarget || this.fastCanvas?.isCommand?.(context, input)) return undefined;
    const fallback = projectFolders(this.sessions).defaultContext(serviceActor(context), context.projectId);
    if (!fallback) return undefined;
    try { return { executionContext: fallback, localTools: await validate(fallback) }; }
    catch (error) { if (error instanceof CloudError && [403, 409, 503, 504].includes(error.status)) return undefined; throw error; }
  }

  async start(context: HostContext, _durableId: string, input: RunIntent): Promise<RunReceipt> {
    const admissionStartedAt = now();
    assertContract('RunIntent', input);
    const fence = captureCommitFence(context, this.runtime.services?.authority, this.runtime.services?.gate);
    const board = this.sessions.board(serviceActor(context), input.boardId);
    if (board.projectId !== context.projectId) fail(403, 'board_forbidden', 'auth', 'Board belongs to another project.');
    const key = canonicalJson([context.conversationId, input.clientRequestId]);
    const previous = this.sessions.store.get<{ runId: string; digest: string; submissionDigest?: string; submission?: PreparedRunInput; submitted?: boolean }>('durable_run_request', key);
    const digest = canonicalJson(input);
    if (previous && previous.digest !== digest) fail(409, 'request_conflict', 'conflict', 'Run request identity was reused with different content.');
    if (!previous && board.revision !== input.expectedBoardRevision) fail(409, 'board_stale', 'conflict', 'Board changed before run admission.');
    if (input.selectedTarget) this.sessions.auth.useDevice(context.principalId, input.selectedTarget.deviceId, context.projectId);
    const reloadCommand = /^\/reload(?:[ \t]+[^\r\n]*)?$/.test(input.intent.trim());
    const activeId = this.sessions.store.get<string>('durable_active_run', context.conversationId);
    const active = activeId ? this.sessions.store.get<RunRecord>('run', activeId) : undefined;
    if (previous) await authorizeRunInput(this.sessions, this.runtime.host.artifacts, context, previous.submission?.artifactRefs
      ?? [...input.inputArtifactRefs, ...input.selectionRefs.map(selection => selection.artifactRef), ...input.annotations.map(annotation => annotation.artifactRef)]);
    if (previous && (previous.submitted || this.sessions.store.require<RunRecord>('run', previous.runId).run.phase === 'terminal')) {
      await this.observe?.(context, _durableId, previous.runId);
      return this.receipt(this.sessions.store.require<RunRecord>('run', previous.runId));
    }
    if (!previous && await this.fastCanvas?.busy(context)) fail(409, 'canvas_task_busy', 'conflict', 'A canvas operation is still running. Wait for it or cancel it before starting another task.');
    await this.fastCanvas?.preflight(context, _durableId, input);
    let localTools=previous?undefined:await localAgents(this.sessions).validateExecutionContext(serviceActor(context),context.projectId,input.executionContext);
    if (!previous && !input.executionContext) {
      const implicit = await this.implicitScope(context, _durableId, input, active, reloadCommand);
      if (implicit) { localTools = implicit.localTools; input = { ...input, executionContext: implicit.executionContext }; }
    }
    let submission = previous?.submission ?? await prepareRunInput(this.sessions, this.runtime.host, context, board, input, localTools);
    let submissionDigest = previous?.submissionDigest ?? bytesHash(Buffer.from(canonicalJson({ input, content: digestView(submission.content) })));
    const busy = await runtimeConversationBusy(this.runtime.harness, _durableId);
    if(!previous && active && busy && canonicalJson(active.run.frozenInput.executionContext??{location:'cloud'})!==canonicalJson(input.executionContext??{location:'cloud'}))fail(409,'execution_context_busy','conflict','Execution workspace and MCP selection are frozen for the active run. Finish it before changing scope.');
    if (!previous && active && busy && input.workerConfig && canonicalJson(active.run.frozenInput.workerConfig ?? {}) !== canonicalJson(this.workerCatalog ? freezeWorkerConfig(this.workerCatalog(), input.workerConfig) : input.workerConfig)) fail(409, 'worker_config_busy', 'conflict', 'Worker selection is frozen for the active run. Finish it before changing models.');
    if (!previous && this.workerCatalog && !(active && busy)) submission.frozenInput.workerConfig = freezeWorkerConfig(this.workerCatalog(), input.workerConfig);
    const acquisitionKey = designAcquisitionKey(input, submission.frozenInput.designBasis);
    // The scan and alias write share the admission fence after every preparation await.
    const equivalent = !previous && acquisitionKey ? unwrapHost(commitAfterAwait(fence, () => this.sessions.store.transaction(() => {
      const found = activeDesignAcquisition(this.sessions.store.all<RunRecord>('run'), context, acquisitionKey);
      if (!found) return undefined;
      const originalKey = canonicalJson([context.conversationId, found.run.frozenInput.clientRequestId]);
      const original = this.sessions.store.get<{ submitted?: boolean }>('durable_run_request', originalKey);
      if (!original?.submitted) fail(409, 'design_acquisition_pending', 'conflict', 'An equivalent design check is awaiting admission. Retry its original request before starting another check.');
      this.sessions.store.put('durable_run_request', key, { runId: found.run.runId, digest, submissionDigest, submission, submitted: true });
      return found;
    }))) : undefined;
    if (equivalent) return this.receipt(equivalent);
    if (!previous && active && busy && input.designVerification) fail(409, 'design_scope_busy', 'conflict', 'Finish the current task before accepting a new design verification scope. The current task retains its original acceptance scope.');
    const runId = previous?.runId ?? (!reloadCommand && active && busy ? active.run.runId : id());
    if (!previous) unwrapHost(commitAfterAwait(fence, () => this.sessions.store.transaction(() => {
      this.sessions.store.admit();
      if (!this.sessions.store.get<RunRecord>('run', runId)) {
        const approval = resolveApprovalMode(submission.frozenInput, this.sessions.project(serviceActor(context), context.projectId).settings);
        const run: RunRecord = { ...(acquisitionKey ? { designAcquisitionKey: acquisitionKey } : {}), durable: true, projectId: context.projectId, principalId: context.principalId, bundle: this.sessions.bundle,
          modelState: 'not_started', metrics: { modelTurns: 0, invalidToolCalls: 0 },
          run: { runId, conversationId: context.conversationId, acceptedAt: admissionStartedAt, deliveryPolicy: deliveryPolicy(input.deliveryProfile, admissionStartedAt), phase: 'accepted', outcome: null,
            revision: 0, eventCursor: this.sessions.store.cursor(context.conversationId), frozenInput: { ...submission.frozenInput, approvalMode: approval.approvalMode }, approvalResolution: approval.approvalResolution,
            frozenInputRefs: submission.artifactRefs, executionSummaries: [], artifactRefs: [],
            cancelSummary: { requested: false, modelStopped: true, executions: [] } },
        };
        submission = withDeliveryPolicy(submission, run.run.deliveryPolicy!);
        submissionDigest = bytesHash(Buffer.from(canonicalJson({ input, content: digestView(submission.content) })));
        localAgents(this.sessions).freezeRunScope(serviceActor(context),run);
        this.sessions.store.put('run', runId, run);
        localAgents(this.sessions).mcp?.freeze(context.projectId,runId,submission.frozenInput.executionContext?.mcpServerIds??[]);
        this.sessions.store.append(context.conversationId, 'run.accepted', this.receipt(run), runId);
      }
      this.sessions.store.put('durable_run_request', key, { runId, digest, submissionDigest, submission });
    })));
    await this.observe?.(context, _durableId, runId);
    const reload = await handleSnapshotReloadCommand(this.runtime.host.snapshot, context, input.intent);
    if (reload.handled) {
      unwrapHost(reload.result);
      const record = this.sessions.store.require<RunRecord>('run', runId);
      record.run.phase = 'terminal'; record.run.outcome = 'succeeded'; record.run.revision++;
      unwrapHost(commitAfterAwait(fence, () => this.sessions.store.transaction(() => {
        this.sessions.store.put('run', runId, record);
        this.sessions.store.append(context.conversationId, 'run.finished', this.receipt(record), runId);
      })));
      return this.receipt(record);
    }
    const submitted = unwrapHost(commitAfterAwait(fence, () => {
      this.sessions.store.put('durable_active_run', context.conversationId, runId);
      this.sessions.store.put('durable_user_input', userInputProjectionKey(context.conversationId, submission.text), { runId, text: input.intent, artifactRefs: submission.artifactRefs });
      return (async () => {
        if (!busy && await this.fastCanvas?.schedule(context, _durableId, runId, submission)) return;
        return this.runtime.receipts.submit(context, { type: 'input', content: submission.content, requestId: `user:${input.clientRequestId}`, whenBusy: 'steer' });
      })();
    }));
    await submitted;
    const current = this.sessions.store.require<RunRecord>('run', runId);
    unwrapHost(commitAfterAwait(fence, () => this.sessions.store.transaction(() => {
      if (current.run.phase === 'accepted') {
        current.run.phase = 'running'; current.run.revision++; current.modelState = 'running'; current.run.cancelSummary.modelStopped = false;
        this.sessions.store.put('run', runId, current);
        this.sessions.store.append(context.conversationId, 'run.stateChanged', this.receipt(current), runId);
      }
      this.sessions.store.put('durable_run_request', key, { runId, digest, submissionDigest, submission, submitted: true });
    })));
    return this.receipt(current);
  }

  async answer(context: HostContext, _id: string, raw: unknown, author?: AgentAuthor): Promise<RunReceipt> {
    const input = assertContract<InputResponseRequest>('InputResponseRequest', raw);
    const questionRunId = this.sessions.store.get<string>('durable_question_run', `${context.conversationId}:${input.inputRequestId}`);
    const questionRun = questionRunId ? this.sessions.store.require<RunRecord>('run', questionRunId) : this.current(context.conversationId);
    if (questionRun.run.phase === 'terminal' && ['cancelled', 'abandoned'].includes(questionRun.run.outcome ?? '')
      && questionRun.run.inputRequest?.blocking !== false) fail(409, 'input_stale', 'conflict', 'A stopped task cannot accept a blocking answer.');
    const currentQuestion = questionRun.run.inputRequest;
    const replayedOverride = this.sessions.store.get('request', `input:${questionRun.run.runId}:${input.clientRequestId}`);
    if (this.canvas && !author && (this.canvas.canvasActions.canOverride(questionRun, this.canvas.canvasActions.input(questionRun, input.inputRequestId))
      || replayedOverride)) {
      const receipt = this.canvas.answer(serviceActor(context), questionRun.run.runId, input);
      if (!replayedOverride && await runtimeConversationBusy(this.runtime.harness, _id)) await this.runtime.receipts.submit(context, { type: 'input', content: 'The person overrode the prior AI decision: ' + canonicalJson(input.answers), requestId: `decision-override:${input.clientRequestId}`, whenBusy: 'steer' });
      return receipt;
    }
    if (currentQuestion?.inputRequestId === input.inputRequestId
      && (currentQuestion.status !== 'open' || currentQuestion.inputRevision !== input.inputRevision)) {
      fail(409, 'input_stale', 'conflict', 'This question was answered, changed or cancelled. Refresh to check.');
    }
    const identities = this.sessions.store.get<ProjectedQuestionIdentity[]>('durable_question_mapping', `${context.conversationId}:${input.inputRequestId}`);
    const marked = new Map<string, string>();
    for (const answer of input.answers) if (answer.kind === 'text' && answer.mark) {
      await authorizeRunInput(this.sessions, this.runtime.host.artifacts, context, [answer.mark.artifactRef, ...(answer.mark.sourceArtifactRef ? [answer.mark.sourceArtifactRef] : [])]);
      const artifact = this.sessions.artifacts.authorize(serviceActor(context), answer.mark.artifactRef);
      if (artifact.availability !== 'available' || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(artifact.mediaType)) fail(400, 'answer_invalid', 'validation', 'Sketch evidence must be an available image.');
      marked.set(answer.questionId, JSON.stringify({ schemaVersion: 'aimo/answer-mark/v1', text: answer.text, mark: { ...answer.mark,
        readPath: `/aimo/artifacts/${artifact.artifactId}/${artifact.version}/${artifact.name}` } }));
    }
    const answers = input.answers.map(answer => {
      if (answer.kind === 'target') fail(400, 'answer_invalid', 'validation', 'Answer target questions with a declared choice.');
      if (!identities) return { id: answer.questionId, answer: answer.kind === 'text' ? marked.get(answer.questionId) ?? answer.text : answer.optionId };
      const question = identities.find(question => question.questionId === answer.questionId)
        ?? fail(400, 'answer_invalid', 'validation', 'Unknown question identifier.');
      if (answer.kind === 'text') {
        if (question.options?.length) fail(400, 'answer_invalid', 'validation', 'Answer choice questions with an offered option.');
        return { id: question.id, answer: marked.get(answer.questionId) ?? answer.text };
      }
      const index = question.options?.findIndex((_option, index) => projectedOptionId(index) === answer.optionId) ?? -1;
      if (index < 0) fail(400, 'answer_invalid', 'validation', 'Unknown option identifier.');
      return { id: question.id, answer: question.options![index]! };
    });
    unwrapHost(await this.runtime.host.questions.answer(context, { requestId: input.inputRequestId, expectedRevision: input.inputRevision, answers }));
    if (this.canvas) this.sessions.store.transaction(() => {
      this.sessions.store.put('input_answer', `${questionRun.run.runId}:${input.inputRequestId}`, { runId: questionRun.run.runId, inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: input.answers, clientRequestId: input.clientRequestId, acceptedAt: now(), principalId: questionRun.principalId });
      this.canvas!.canvasActions.recordAnswer(questionRun, input.inputRequestId, input.answers, author ?? { kind: 'human', principalId: context.principalId, at: now() });
    });
    return this.receipt(this.current(context.conversationId));
  }

  async stop(context: HostContext): Promise<void> { await this.runtime.stop(context); }
  async cancelExecution(context: HostContext, executionId: string) {
    return { executionId, ...unwrapHost(await this.runtime.host.executions.cancel(context, [executionId]))[executionId]! };
  }

  async read(context: HostContext): Promise<Pick<Conversation, 'messages' | 'currentRun' | 'eventCursor'>> {
    return this.sessions.store.transaction(() => {
      const messages = this.sessions.store.all<Message & { conversationId: string }>('durable_message')
        .filter(message => message.conversationId === context.conversationId).map(({ conversationId: _id, ...message }) => message);
      // Upgrade compatibility for row metadata published before it used durable_message.
      const known = new Set(messages.map(message => message.messageId));
      for (const row of this.sessions.store.all<{ conversationId: string; message: Message }>('stream_projection')) {
        if (row.conversationId === context.conversationId && ['aimo_delivery', 'aimo_composition', 'aimo_annotation', 'aimo_decision'].includes(row.message.tool?.name ?? '') && !known.has(row.message.messageId)) messages.push(row.message);
      }
      const runId = this.sessions.store.get<string>('durable_active_run', context.conversationId);
      return { messages, currentRun: runId ? this.sessions.store.require<RunRecord>('run', runId).run : null, eventCursor: this.sessions.store.cursor(context.conversationId) };
    });
  }

  statusEvents(conversationId: string, status: Readonly<StatusDocument> | undefined, eventId: (kind: string) => string, occurredAt: string): ProjectionEventDraft[] {
    if (!status) return [];
    const runId = this.sessions.store.get<string>('durable_active_run', conversationId);
    if (!runId || this.sessions.store.get('design_workflow_run', runId)) return [];
    const record = this.sessions.store.require<RunRecord>('run', runId);
    record.run.phase = status.state === 'waiting_input' ? 'waiting_input' : status.state === 'stopping' ? 'cancelling'
      : ['idle', 'stopped', 'delivered'].includes(status.state) ? 'terminal' : 'running';
    record.modelState = record.run.phase === 'terminal' ? 'stopped' : 'running';
    record.run.cancelSummary.modelStopped = record.modelState === 'stopped';
    record.run.outcome = record.run.phase !== 'terminal' ? null : terminalOutcome(record.run, status);
    if (status.state === 'stopped' && record.run.inputRequest?.blocking !== false && record.run.inputRequest?.status === 'open') record.run.inputRequest.status = 'cancelled';
    if (record.run.outcome === 'blocked') record.run.blockers = unresolvedBlockers(record.run); else delete record.run.blockers;
    this.economy(record);
    record.run.revision++; this.sessions.store.put('run', runId, record);
    return [{ eventId: eventId(`run.stateChanged:${runId}`), conversationId, runId, occurredAt, type: 'run.stateChanged', payload: this.receipt(record) },
      ...(record.run.phase === 'terminal' ? [{ eventId: eventId(`run.finished:${runId}`), conversationId, runId, occurredAt,
        type: 'run.finished' as const, payload: { ...this.receipt(record), phase: 'terminal' as const } }] : [])];
  }

  questionEvents(conversationId: string, document: Readonly<import('@aimo/durable-host').JsonObject>, _eventId: (kind: string) => string, occurredAt: string): ProjectionEventDraft[] {
    const events: ProjectionEventDraft[] = [];
    const questions = document.requests as unknown as Record<string, import('../host/question-service.js').HostQuestionRecord>;
    for (const question of Object.values(questions ?? {})) {
      const key = `${conversationId}:${question.requestId}`;
      const runId = this.sessions.store.get<string>('durable_question_run', key)
        ?? this.sessions.store.get<string>('durable_active_run', conversationId);
      if (!runId) continue;
      this.sessions.store.put('durable_question_run', key, runId);
      const run = this.sessions.store.require<RunRecord>('run', runId);
      const previous = run.run.inputRequest;
      const overridden = this.sessions.store.get<{ inputRevision: number; author?: { kind: string } }>('input_answer', `${runId}:${question.requestId}`);
      if (overridden?.author?.kind === 'human' && overridden.inputRevision >= question.revision && previous?.inputRequestId === question.requestId && previous.inputRevision > question.revision) continue;
      const identities = projectQuestionIdentities(question.questions);
      this.sessions.store.put('durable_question_mapping', key, identities);
      const request: import('@aimo/contracts').InputRequest = { inputRequestId: question.requestId, inputRevision: question.revision, runId,
        createdAt: previous?.inputRequestId === question.requestId ? previous.createdAt : occurredAt,
        status: question.blocking && run.run.phase === 'terminal' && ['cancelled', 'abandoned'].includes(run.run.outcome ?? '') ? 'cancelled'
          : question.state === 'open' ? 'open' : question.state === 'answered' ? 'answered' : 'cancelled', blocking: question.blocking,
        questions: question.questions.map((value, index) => {
          const questionId = identities[index]!.questionId;
          if (!value.options?.length) return { questionId, kind: 'text' as const, prompt: value.prompt, required: question.blocking };
          const defaultIndex = value.default === undefined ? -1 : value.options.indexOf(value.default);
          const defaultOptionId = defaultIndex < 0 ? undefined : projectedOptionId(defaultIndex);
          return { questionId, kind: 'choice' as const, prompt: value.prompt, required: question.blocking,
            options: value.options.map((option, index) => ({ optionId: projectedOptionId(index), label: option })) as [ { optionId: string; label: string }, ...{ optionId: string; label: string }[] ],
            ...(defaultOptionId ? { defaultOptionId, ...(!question.blocking ? { assumedOptionId: defaultOptionId } : {}) } : {}),
          };
        }) as import('@aimo/contracts').InputRequest['questions'],
      };
      if (!previous || previous.inputRequestId === question.requestId || request.status === 'open') {
        if (canonicalJson(previous ?? null) === canonicalJson(request)) continue;
        run.run.inputRequest = request;
        run.run.revision++;
        this.sessions.store.put('run', runId, run);
      }
      const eventId = `${conversationId}:q:v2:${question.requestId}:${question.revision}:${question.state}`;
      this.sessions.store.put('durable_input_request', `${runId}:${question.requestId}`, request);
      if (request.status === 'open') events.push({ eventId, conversationId, runId, occurredAt, type: 'input.requested', payload: request });
      else events.push({ eventId, conversationId, runId, occurredAt, type: 'run.stateChanged', payload: this.receipt(run) });
    }
    return events;
  }

  /** Observation only, like the legacy run view: token accounting never feeds a prompt, tool result or continuation. */
  private economy(record: RunRecord): void {
    record.run.contextEconomy = contextEconomy(record.metrics);
    record.run.cooperationEconomy = cooperationEconomy(record.metrics, { directGenerationsWithoutReason: this.sessions.unexplainedDirectGenerations(record.run.runId) });
  }

  /**
   * Parent model turns and tool results become run metrics as their entries are projected. The
   * projector commits this with its entry checkpoint, so a replayed entry is never counted twice.
   */
  observeEntry(conversationId: string, entry: import('@aimo/durable-host').EntryRecord): void {
    if (entry.kind !== 'pi.assistant' && entry.kind !== 'pi.tool-result') return;
    const runId = entry.byTaskId && this.sessions.store.get<string>('durable_task_run', String(entry.byTaskId));
    const record = runId ? this.sessions.store.get<RunRecord>('run', runId) : undefined;
    // Forks retain parent entries as history; they are the parent run's work, not the fork's.
    if (!record?.durable || record.run.conversationId !== conversationId) return;
    const metrics = record.metrics;
    for (const message of (entry as { model?: unknown }).model as Record<string, unknown>[] ?? []) {
      if (entry.kind === 'pi.assistant' && message.role === 'assistant') {
        const usage = (message.usage ?? {}) as Record<string, unknown>;
        const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
        metrics.durableRequestId = `durable:${entry.id}`; metrics.modelTurns++;
        recordDiagnostic(metrics, { kind: 'model', requestId: metrics.durableRequestId, durationMs: count(message.durationMs),
          inputTokens: count(usage.input), cacheReadTokens: count(usage.cacheRead), outputTokens: count(usage.output), reasoningTokens: count(usage.reasoning),
          ...(typeof message.provider === 'string' ? { provider: message.provider } : {}), ...(typeof message.model === 'string' ? { model: message.model } : {}) });
      } else if (entry.kind === 'pi.tool-result' && message.role === 'toolResult' && typeof message.toolName === 'string') {
        recordDiagnostic(metrics, { kind: 'tool', ...(metrics.durableRequestId ? { requestId: metrics.durableRequestId } : {}),
          ...(typeof message.toolCallId === 'string' ? { toolCallId: message.toolCallId } : {}), name: message.toolName,
          durationMs: typeof message.durationMs === 'number' && message.durationMs >= 0 ? message.durationMs : 0, isError: message.isError === true, source: 'cloud' });
      }
    }
    this.economy(record);
    this.sessions.store.put('run', record.run.runId, record);
  }

  deliveryEvents(conversationId: string, entry: import('@aimo/durable-host').EntryRecord, occurredAt: string): ProjectionEventDraft[] | undefined {
    if (entry.kind !== 'aimo.delivery') return undefined;
    const runId = entry.byTaskId && this.sessions.store.get<string>('durable_task_run', String(entry.byTaskId));
    if (!runId) throw new Error('Committed delivery has no authorized web run binding.');
    const record = this.sessions.store.require<RunRecord>('run', runId);
    if (!record.durable) throw new Error('Delivery requires a Durable web run.');
    // Forks retain parent entries as history; they must not claim the parent's delivery as their own.
    if (record.run.conversationId !== conversationId) return [];
    const data = entry.data as unknown as { summary: string; deliverables: { artifactRef?: import('@aimo/contracts').ArtifactRef }[]; localDocuments?: { previewRef?: import('@aimo/contracts').ArtifactRef }[] };
    // A delivered native document appears through its newest read capture; refs listed twice stay one card.
    const refs = [...new Map([...data.deliverables.map(deliverable => deliverable.artifactRef), ...(data.localDocuments ?? []).map(local => local.previewRef)]
      .flatMap(ref => ref ? [[`${ref.artifactId}:${ref.version}`, ref] as const] : [])).values()];
    // Constraints the run registered are delivered with it, so they are visible without the agent listing them.
    for (const ref of constraintOutputs(this.sessions.store, runId)) if (!refs.some(value => value.artifactId === ref.artifactId && value.version === ref.version)) refs.push(ref);
    if (canonicalJson(record.run.deliverableRefs ?? []) !== canonicalJson(refs) || record.completion?.summary !== data.summary) {
      record.run.deliverableRefs = refs;
      record.completion = { summary: data.summary, verifiedAt: occurredAt };
      this.canvas?.composition.prepare(record);
      record.run.revision++;
      this.sessions.store.put('run', runId, record);
    }
    if (this.canvas) queueMicrotask(() => { void this.canvas!.composition.compose(runId).catch(error => {
      try { this.sessions.store.put('canvas_projection_error', runId, { code: 'composition_failed', message: String(error), at: now() }); } catch { /* shutdown */ }
    }); });
    return [
      { eventId: `${conversationId}:e:${entry.id}:delivery-message`, conversationId, runId, occurredAt, type: 'message.completed', payload: { messageId: `${conversationId}:delivery:${entry.id}`, role: 'assistant', text: data.summary, artifactRefs: refs, createdAt: occurredAt, runId } },
      { eventId: `${conversationId}:e:${entry.id}:delivery-declaration`, conversationId, runId, occurredAt, type: 'message.completed', payload: { messageId: `delivery:${runId}`, role: 'tool', text: data.summary, artifactRefs: refs, createdAt: occurredAt, runId, tool: { toolCallId: `delivery:${runId}`, name: 'aimo_delivery', status: 'succeeded' } } },
      { eventId: `${conversationId}:e:${entry.id}:delivery`, conversationId, runId, occurredAt, type: 'run.stateChanged', payload: this.receipt(record) },
    ];
  }

  private current(conversationId: string): RunRecord {
    return this.sessions.store.require<RunRecord>('run', this.sessions.store.get<string>('durable_active_run', conversationId)
      ?? fail(409, 'run_missing', 'conflict', 'Conversation has no admitted run.'));
  }
  private receipt(record: RunRecord): RunReceipt {
    const { runId, conversationId, phase, outcome, acceptedAt, revision } = record.run;
    return { runId, conversationId, phase, outcome, acceptedAt, revision, eventCursor: this.sessions.store.cursor(conversationId) };
  }
}

/** Image bytes are digested, not embedded, so large attachments stay within canonical JSON string limits. */
export function digestView(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map(block => block && typeof block === 'object' && (block as { type?: string }).type === 'image' && typeof (block as { data?: unknown }).data === 'string'
    ? { type: 'image', mimeType: (block as { mimeType?: string }).mimeType, sha256: bytesHash(Buffer.from((block as { data: string }).data, 'base64')) }
    : block);
}

/**
 * A Durable run ends when the model turn ends; its executions may still be unresolved. The product run outcome must
 * respect the published run semantics: success needs complete, reconciled executions; cancellation needs confirmed
 * execution terminals. Otherwise the run is blocked (unresolved effects) or abandoned (stopped with open effects).
 */
export function terminalOutcome(run: RunRecord['run'], status: Readonly<StatusDocument>): NonNullable<RunRecord['run']['outcome']> {
  if (status.error) return 'failed';
  const unresolved = run.executionSummaries.some(execution => execution.outcome === 'unknown' || execution.resultCompleteness !== 'complete');
  if (status.state === 'stopped') {
    const confirmed = !run.executionSummaries.some(execution => execution.outcome === 'unknown') && run.cancelSummary.executions.every(execution => execution.terminalConfirmed);
    return confirmed && run.cancelSummary.modelStopped ? 'cancelled' : 'abandoned';
  }
  return unresolved ? 'blocked' : 'succeeded';
}

/** Stored runs from before the semantic outcome rule are corrected when read. */
export function normalizeTerminalRun<T extends RunRecord['run'] | null | undefined>(run: T): T {
  if (!run || run.phase !== 'terminal') return run;
  if (run.outcome === 'succeeded' && run.executionSummaries.some(execution => execution.outcome === 'unknown' || execution.resultCompleteness !== 'complete')) return { ...run, outcome: 'blocked', blockers: unresolvedBlockers(run) };
  if (run.outcome === 'blocked' && !run.blockers?.length) return { ...run, blockers: unresolvedBlockers(run) };
  if (run.outcome === 'cancelled' && (!run.cancelSummary.modelStopped || run.executionSummaries.some(execution => execution.outcome === 'unknown')
    || run.cancelSummary.executions.some(execution => !execution.terminalConfirmed))) return { ...run, outcome: 'abandoned' };
  return run;
}

/** The published run contract requires a blocked run to say what blocks it and what to do next. */
export function unresolvedBlockers(run: RunRecord['run']): NonNullable<RunRecord['run']['blockers']> {
  const open = run.executionSummaries.filter(execution => execution.outcome === 'unknown' || execution.resultCompleteness !== 'complete').length;
  return [{ blockedBy: 'host', code: 'execution_unresolved',
    message: `${open} host execution result(s) are unknown or incomplete; the model turn ended before they were reconciled.`,
    next: { tool: 'aimo_execution', hint: 'Ask AiMo to check or reconcile the open executions, then continue.' } }];
}
