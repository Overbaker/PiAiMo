// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ProjectBoardService } from './project-board.js';
import { ConversationAccessService } from './conversations.js';
import { ResourceAuthorizationService } from './authorization.js';
import { RunViewService } from './runs.js';
import { ExecutionRecordService } from './executions.js';
import type { Auth } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { DeviceGateway } from '../gateway.js';
import type { Store } from '../store.js';
import type { ManagedBundle } from '../records.js';
import type { TaskProgress } from '../task-progress.js';
import type { WorkflowFailures } from '../workflow-blockers.js';
import type { ExecutionNotices } from '../execution-notices.js';
import type { VisualWorkflow } from '../visual-workflow.js';
import type { LocalTransfers } from '../local-transfers.js';
import type { CloudSubagents } from '../subagents/bridge.js';
import type { LearningHooks } from '../learning/ports.js';
import type { ExperienceLibraries } from '../experience/libraries.js';
import type { ProjectWorkspace } from '../workspace/index.js';
import type { Actor } from '../auth.js';
import type { ArtifactRef, Board, BoardPatch, ExecutionResult, InputAnswer, Project, Run, RunReceipt, TargetAddress } from '@aimo/contracts';
import type { ConversationRecord, ExecutionRecord, RunRecord } from '../records.js';
import type { WorkingSets } from '../working-set.js';
import * as contracts from '@aimo/contracts';

export interface CloudServiceDependencies {
  store: Store; auth: Auth; artifacts: Artifacts; devices: DeviceGateway; bundle: ManagedBundle; deviceInputs: LocalTransfers;
  progress: TaskProgress; failures: WorkflowFailures; notices: ExecutionNotices; visual: VisualWorkflow;
  options: { projectWorkspace?: ProjectWorkspace; decisions?: import('../subagents/decision-gates.js').DecisionPort; dataDirectory?: string };
  inputWaiters: Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>;
  noticeFinishing: Set<string>;
  workers?: Pick<CloudSubagents, 'snapshot' | 'authorizesCandidate' | 'readsCandidate'>;
  learning?: LearningHooks; experience?: ExperienceLibraries;
}

export class CloudServices {
  constructor(private readonly dependencies: CloudServiceDependencies) {}
  get store() { return this.dependencies.store; }
  get auth() { return this.dependencies.auth; }
  get artifacts() { return this.dependencies.artifacts; }
  get devices() { return this.dependencies.devices; }
  get bundle() { return this.dependencies.bundle; }
  get deviceInputs() { return this.dependencies.deviceInputs; }
  get progress() { return this.dependencies.progress; }
  get failures() { return this.dependencies.failures; }
  get notices() { return this.dependencies.notices; }
  get visual() { return this.dependencies.visual; }
  get options() { return this.dependencies.options; }
  get inputWaiters() { return this.dependencies.inputWaiters; }
  get noticeFinishing() { return this.dependencies.noticeFinishing; }
  get workers() { return this.dependencies.workers; }
  get learning() { return this.dependencies.learning; }
  get experience() { return this.dependencies.experience; }
  readonly project_board = new ProjectBoardService(this);
  readonly conversations = new ConversationAccessService(this);
  readonly authorization = new ResourceAuthorizationService(this);
  readonly runs = new RunViewService(this);
  readonly executions = new ExecutionRecordService(this);
  project(actor: Actor, projectId: string): Project { return this.project_board.project(actor, projectId); }
  createProject(actor: Actor, name: string): Project { return this.project_board.createProject(actor, name); }
  updateProjectSettings(actor: Actor, projectId: string, request: contracts.ProjectSettingsUpdate): Project { return this.project_board.updateProjectSettings(actor, projectId, request); }
  board(actor: Actor, boardId: string): Board { return this.project_board.board(actor, boardId); }
  createBoard(actor: Actor, projectId: string, name: string): Board { return this.project_board.createBoard(actor, projectId, name); }
  patchBoard(actor: Actor, boardId: string, request: BoardPatch): Board { return this.project_board.patchBoard(actor, boardId, request); }
  conversationRecord(actor: Actor, conversationId: string): ConversationRecord { return this.conversations.conversationRecord(actor, conversationId); }
  workingSets(actor: Actor, conversationId: string): WorkingSets { return this.conversations.workingSets(actor, conversationId); }
  getWorkingSet(actor: Actor, conversationId: string): contracts.ConversationWorkingSet { return this.conversations.getWorkingSet(actor, conversationId); }
  updateWorkingSet(actor: Actor, conversationId: string, change: contracts.WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): contracts.ConversationWorkingSet { return this.conversations.updateWorkingSet(actor, conversationId, change, insertion); }
  updateWorkingSetState(actor: Actor, conversationId: string, change: contracts.WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): { next: contracts.ConversationWorkingSet; resumed: Array<{ runId: string; answers: InputAnswer[] }> } { return this.conversations.updateWorkingSetState(actor, conversationId, change, insertion); }
  wakeInputWaiters(resumed: Array<{ runId: string; answers: InputAnswer[] }>): void { return this.conversations.wakeInputWaiters(resumed); }
  supersedeWorkingSetWait(actor: Extract<Actor, { kind: 'user' }>, conversationId: string, revision: number): Array<{ runId: string; answers: InputAnswer[] }> { return this.conversations.supersedeWorkingSetWait(actor, conversationId, revision); }
  proposeWorkingSet(actor: Actor, conversationId: string, change: contracts.WorkingSetProposalRequest, source: 'user' | 'model' = 'user'): contracts.WorkingSetProposal { return this.conversations.proposeWorkingSet(actor, conversationId, change, source); }
  decideWorkingSet(actor: Actor, conversationId: string, decision: contracts.WorkingSetDecision, finishWait = true): contracts.ConversationWorkingSet { return this.conversations.decideWorkingSet(actor, conversationId, decision, finishWait); }
  validateTarget(actor: Actor, projectId: string, target: TargetAddress): void { return this.authorization.validateTarget(actor, projectId, target); }
  observedDocumentTarget(deviceId: string, hostInstanceId: string, targetKind: 'Rhino' | 'Grasshopper', documentId: string): TargetAddress { return this.authorization.observedDocumentTarget(deviceId, hostInstanceId, targetKind, documentId); }
  authorizedRunArtifact(record: RunRecord, ref: ArtifactRef, executor?: { toolCallId: string }): void { return this.authorization.authorizedRunArtifact(record, ref, executor); }
  authorizedRunArtifactId(record: RunRecord, artifactId: string): boolean { return this.authorization.authorizedRunArtifactId(record, artifactId); }
  answerMarkRefs(runId: string): ArtifactRef[] { return this.authorization.answerMarkRefs(runId); }
  validateExecutionResult(execution: ExecutionRecord, result: ExecutionResult): void { return this.authorization.validateExecutionResult(execution, result); }
  getRun(actor: Actor, runId: string): RunRecord { return this.runs.getRun(actor, runId); }
  runView(actor: Actor, runId: string): contracts.Run { return this.runs.runView(actor, runId); }
  visibleRun(actor: Actor, run: contracts.Run): contracts.Run { return this.runs.visibleRun(actor, run); }
  taskActions(record: RunRecord): contracts.TaskAction[] { return this.runs.taskActions(record); }
  outstandingDeferredInputs(record: RunRecord): contracts.InputRequest[] { return this.runs.outstandingDeferredInputs(record); }
  saveRun(record: RunRecord, accepted = false): void { return this.runs.saveRun(record, accepted); }
  unexplainedDirectGenerations(runId: string): number { return this.runs.unexplainedDirectGenerations(runId); }
  receipt(run: Run): RunReceipt { return this.runs.receipt(run); }
  getExecutionResult(actor: Actor, executionId: string): ExecutionResult { return this.executions.getExecutionResult(actor, executionId); }
  refreshExecutions(record: RunRecord): void { return this.executions.refreshExecutions(record); }
  executionChanged(execution: ExecutionRecord): void { return this.executions.executionChanged(execution); }
}
