// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, canonicalJson, type Annotation, type ArtifactRef, type BoardPatch, type InputAnswer, type InputRequest, type Message, type TaskActionDecision } from '@aimo/contracts';
import type { Actor } from './auth.js';
import { ANCHOR_MEDIA_TYPE, anchorPublicationKey, parseAnchorJson, type AnchorAuthor, type AnchorV1 } from './anchor-entities.js';
import { approvalModeOf } from './approval-mode.js';
import type { InputAnswerRecord, RunRecord } from './records.js';
import type { AiMoSessionService } from './sessions.js';
import { digest, fail, id, now } from './store.js';
import { publishRowMessage } from './row-messages.js';

/** Persisted Annotation.color data. The canvas maps this AI sentinel to its tertiary token. */
export const AGENT_ANNOTATION_COLOR = '#715574'; // color-literal-ok: persisted annotation data, current M3 tertiary
export type AgentAuthor = Extract<AnchorAuthor, { kind: 'agent' }>;
export interface AnnotationMark { kind: 'circle' | 'box' | 'arrow'; box?: { x: number; y: number; w: number; h: number }; points?: [[number, number], [number, number]]; label: string }
export interface AnnotateRequest { artifactRef: ArtifactRef; pageId?: string; marks: AnnotationMark[] }
export type AgentDecisionRequest = { action?: 'answer'; runId?: string; actionId: string; expectedRevision: number; answers: InputAnswer[] } | { action: 'list'; runId?: string };
type Suggestion = { kind: 'confirm_anchor'; artifactRef: ArtifactRef } | { kind: 'decide'; runId: string; actionId: string; decision: TaskActionDecision };
interface Proposal { proposalId: string; runId: string; projectId: string; author: AgentAuthor; suggestion: Suggestion; status: 'suggested' | 'applied' | 'overridden'; result?: unknown }
const sameRef = (a: ArtifactRef, b: ArtifactRef): boolean => a.artifactId === b.artifactId && a.version === b.version;
const key = (...parts: string[]): string => canonicalJson(parts);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, fields: string[]): boolean => Object.keys(value).every(field => fields.includes(field));
const unit = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
function invalid(): never { return fail(400, 'annotation_invalid', 'validation', 'Use at most eight circle, box or arrow marks, coordinates within 0..1 and nonempty labels of at most 40 characters.'); }

export function validateAnnotateRequest(value: unknown): AnnotateRequest {
  if (!object(value) || !only(value, ['artifactRef', 'pageId', 'marks'])) invalid();
  const artifactRef = assertContract<ArtifactRef>('ArtifactRef', value.artifactRef);
  const pageId = value.pageId === undefined ? 'page-1' : assertContract<string>('ProtocolId', value.pageId);
  if (!Array.isArray(value.marks) || !value.marks.length || value.marks.length > 8) invalid();
  const marks = value.marks.map(mark => {
    if (!object(mark) || !only(mark, ['kind', 'box', 'points', 'label']) || typeof mark.label !== 'string' || !mark.label.trim() || Array.from(mark.label).length > 40) invalid();
    if (mark.kind === 'arrow') {
      if (mark.box !== undefined || !Array.isArray(mark.points) || mark.points.length !== 2 || !mark.points.every(point => Array.isArray(point) && point.length === 2 && point.every(unit)) || canonicalJson(mark.points[0]) === canonicalJson(mark.points[1])) invalid();
    } else if (mark.kind === 'circle' || mark.kind === 'box') {
      if (mark.points !== undefined || !object(mark.box) || !only(mark.box, ['x', 'y', 'w', 'h'])) invalid();
      const { x, y, w, h } = mark.box;
      if (!unit(x) || !unit(y) || !unit(w) || !unit(h) || w === 0 || h === 0 || x + w > 1 + 1e-12 || y + h > 1 + 1e-12) invalid();
    } else invalid();
    return structuredClone(mark) as unknown as AnnotationMark;
  });
  return { artifactRef, pageId, marks };
}

/** Existing stroke geometry carries the shape and label in one ordinary board annotation. */
export function annotationFor(mark: AnnotationMark, request: AnnotateRequest, annotationId: string): Annotation {
  const point = (x: number, y: number) => ({ x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) });
  let points: Array<{ x: number; y: number }>;
  if (mark.kind === 'arrow') {
    const [[x0, y0], [x1, y1]] = mark.points!, dx = x1 - x0, dy = y1 - y0, length = Math.hypot(dx, dy), head = Math.min(.035, length / 3);
    points = [point(x0, y0), point(x1, y1), point(x1 - head * dx / length + head * dy / length / 2, y1 - head * dy / length - head * dx / length / 2), point(x1, y1), point(x1 - head * dx / length - head * dy / length / 2, y1 - head * dy / length + head * dx / length / 2)];
  } else {
    const { x, y, w, h } = mark.box!;
    points = mark.kind === 'box' ? [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h), point(x, y)]
      : Array.from({ length: 33 }, (_, i) => point(x + w / 2 + w / 2 * Math.cos(i * Math.PI / 16), y + h / 2 + h / 2 * Math.sin(i * Math.PI / 16)));
    if (mark.kind === 'circle') points[points.length - 1] = { ...points[0]! };
  }
  return assertContract<Annotation>('Annotation', { annotationId, artifactRef: request.artifactRef, pageId: request.pageId ?? 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: AGENT_ANNOTATION_COLOR, kind: 'stroke', points, width: .01, text: mark.label });
}

/** Thin agent adapters over the same board, anchor publication and decision-answer operations used by people. */
export class CanvasAgentActions {
  constructor(private readonly service: AiMoSessionService) {}

  private actor(record: RunRecord): Extract<Actor, { kind: 'user' }> { return { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }; }
  private author(record: RunRecord, toolCallId: string): AgentAuthor { return { kind: 'agent', runId: record.run.runId, toolCallId, at: now() }; }
  private once<T>(record: RunRecord, toolCallId: string, operation: string, input: unknown, apply: () => T): T {
    const storageKey = key(record.run.runId, toolCallId), hash = digest({ operation, input });
    return this.service.store.transaction(() => {
      const prior = this.service.store.get<{ hash: string; result: T }>('canvas_agent_call', storageKey);
      if (prior) { if (prior.hash !== hash) fail(409, 'canvas_tool_replay_conflict', 'conflict', 'Tool call identity was reused with different input.'); return prior.result; }
      this.service.project(this.actor(record), record.projectId);
      const result = apply(); this.service.store.put('canvas_agent_call', storageKey, { hash, result }); return result;
    });
  }

  annotate(record: RunRecord, toolCallId: string, raw: unknown): unknown {
    const input = validateAnnotateRequest(raw);
    // Readability of an intermediate or working-set artifact alone is not annotation authority.
    if (![...record.run.frozenInputRefs, ...(record.run.deliverableRefs ?? [])].some(ref => sameRef(ref, input.artifactRef))) fail(403, 'annotation_artifact_forbidden', 'auth', 'Annotations require this run\'s exact frozen input or delivered artifact version.');
    return this.once(record, toolCallId, 'annotate', input, () => {
      const actor = this.actor(record), artifact = this.service.artifacts.authorize(actor, input.artifactRef);
      if (artifact.projectId !== record.projectId || artifact.availability !== 'available') fail(403, 'annotation_artifact_forbidden', 'auth', 'The annotated artifact is unavailable in this project.');
      const board = this.service.board(actor, record.run.frozenInput.boardId), author = this.author(record, toolCallId);
      const prefix = `mark:${Date.now().toString(36).padStart(10, '0')}:agent:${record.run.runId}:${digest(toolCallId).slice(-16)}`;
      const annotations = input.marks.map((mark, index) => annotationFor(mark, input, `${prefix}:${index}`));
      const patch = assertContract<BoardPatch>('BoardPatch', { expectedRevision: board.revision, operations: annotations.map(annotation => ({ kind: 'upsert_annotation', annotation })) });
      const saved = this.service.patchBoard(actor, board.boardId, patch, author);
      const result = { boardId: board.boardId, boardRevision: saved.revision, annotationIds: annotations.map(a => a.annotationId), author, purpose: 'note' as const };
      this.message(record, `annotation:${digest(toolCallId).slice(-24)}`, 'aimo_annotation', result, [input.artifactRef]);
      return result;
    });
  }

  recordBoardAuthors(boardId: string, request: BoardPatch, author: AnchorAuthor): void {
    for (const operation of request.operations) {
      if (operation.kind === 'upsert_annotation') {
        const storageKey = key(boardId, operation.annotation.annotationId);
        const prior = this.service.store.get<{ author: AnchorAuthor }>('annotation_author', storageKey);
        this.service.store.put('annotation_author', storageKey, { boardId, annotationId: operation.annotation.annotationId, author: prior?.author ?? author, editedBy: author });
      }
    }
  }

  confirmAnchor(record: RunRecord, toolCallId: string, artifactRef: ArtifactRef): unknown {
    assertContract('ArtifactRef', artifactRef);
    this.service.services.authorizedRunArtifact(record, artifactRef);
    const artifact = this.service.artifacts.get(artifactRef);
    if (artifact.mediaType !== ANCHOR_MEDIA_TYPE || artifact.size > 1048576) fail(400, 'anchor_required', 'validation', 'Confirm an exact published anchor.');
    const content = parseAnchorJson(readFileSync(this.service.artifacts.path(artifactRef), 'utf8')) as AnchorV1;
    return this.once(record, toolCallId, 'confirm_anchor', artifactRef, () => {
      if (approvalModeOf(record.run.frozenInput) === 'ask') return this.propose(record, toolCallId, { kind: 'confirm_anchor', artifactRef });
      const author = this.author(record, toolCallId);
      const ref = this.service.publishAnchor(this.actor(record), record.projectId, { parentAnchorRef: artifactRef, content: canonicalJson({ ...content, parentAnchorRef: artifactRef }) }, author);
      const result = { status: 'applied', kind: 'confirm_anchor', artifactRef: ref, author };
      this.message(record, `decision:${digest(toolCallId).slice(-24)}`, 'aimo_decision', result, [ref]); return result;
    });
  }

  decide(record: RunRecord, toolCallId: string, input: AgentDecisionRequest): unknown {
    const target = this.service.getRun(this.actor(record), input.runId ?? record.run.runId);
    if (target.projectId !== record.projectId || target.principalId !== record.principalId) fail(403, 'decision_scope_forbidden', 'auth', 'The decision belongs to another project or initiator.');
    if (input.action === 'list') {
      const inputs = [...this.service.store.all<InputRequest>('deferred_input_request'), ...this.service.store.all<InputRequest>('durable_input_request')].filter(value => value.runId === target.run.runId);
      if (target.run.inputRequest && !inputs.some(value => value.inputRequestId === target.run.inputRequest!.inputRequestId)) inputs.push(target.run.inputRequest);
      return { runId: target.run.runId, actions: inputs.filter(value => value.status === 'open').map(value => ({ actionId: value.inputRequestId, expectedRevision: value.inputRevision, questions: value.questions, blocking: value.blocking !== false })) };
    }
    const decision = assertContract<TaskActionDecision>('TaskActionDecision', { expectedRevision: input.expectedRevision, answers: input.answers, clientRequestId: `agent:${digest([record.run.runId, toolCallId]).slice(-32)}` });
    return this.once(record, toolCallId, 'decide', input, () => {
      const question = this.input(target, input.actionId);
      if (!question || question.inputRevision !== input.expectedRevision || question.status !== 'open') fail(409, 'task_action_stale', 'conflict', 'This decision is no longer open at the supplied revision.');
      this.validateAnswers(question, decision.answers);
      const suggestion: Suggestion = { kind: 'decide', runId: target.run.runId, actionId: input.actionId, decision };
      if (approvalModeOf(record.run.frozenInput) === 'ask') return this.propose(record, toolCallId, suggestion);
      const author = this.author(record, toolCallId), receipt = this.service.decideTaskAction(this.actor(record), target.run.runId, input.actionId, decision, author);
      return { status: 'applied', kind: 'decide', receipt, author };
    });
  }

  private propose(record: RunRecord, toolCallId: string, suggestion: Suggestion): unknown {
    const proposal: Proposal = { proposalId: `suggestion:${digest([record.run.runId, toolCallId]).slice(-32)}`, runId: record.run.runId, projectId: record.projectId, author: this.author(record, toolCallId), suggestion, status: 'suggested' };
    this.service.store.put('canvas_decision_proposal', proposal.proposalId, proposal);
    this.message(record, proposal.proposalId, 'aimo_decision', proposal, suggestion.kind === 'confirm_anchor' ? [suggestion.artifactRef] : []);
    return proposal;
  }

  recordAnchor(projectId: string, parent: ArtifactRef | null, artifactRef: ArtifactRef, author: AnchorAuthor): void {
    const publicationKey = anchorPublicationKey(projectId, artifactRef.artifactId);
    this.service.store.put('anchor_confirmation', key(projectId, artifactRef.artifactId), { artifactRef, parentAnchorRef: parent, author, status: 'applied' });
    const publication = this.service.store.require<Record<string, unknown>>('anchor_publication', publicationKey);
    this.service.store.put('anchor_publication', publicationKey, { ...publication, confirmedBy: author });
    if (author.kind === 'human' && parent) this.resolveProposals(proposal => proposal.projectId === projectId && proposal.suggestion.kind === 'confirm_anchor' && sameRef(proposal.suggestion.artifactRef, parent), { artifactRef, author });
  }

  recordAnswer(record: RunRecord, inputId: string, answers: InputAnswer[], author: AnchorAuthor): void {
    const storageKey = key(record.run.runId, inputId), entry = { runId: record.run.runId, inputRequestId: inputId, answers, author };
    const prior = this.service.store.get<{ author: AnchorAuthor }>('decision_author', storageKey);
    this.service.store.put('decision_author', storageKey, entry);
    this.service.store.put('decision_history', id(), entry);
    // Provenance remains alongside the identical input_answer record shape used by the human path.
    const answer = this.service.store.get<InputAnswerRecord>('input_answer', `${record.run.runId}:${inputId}`);
    if (answer) this.service.store.put('input_answer', `${record.run.runId}:${inputId}`, { ...answer, author });
    if (author.kind === 'agent' || prior?.author.kind === 'agent') this.message(record, `answer:${inputId}`, 'aimo_decision', { status: 'applied', kind: 'decide', ...entry });
    if (author.kind === 'human') this.resolveProposals(proposal => proposal.suggestion.kind === 'decide' && proposal.suggestion.runId === record.run.runId && proposal.suggestion.actionId === inputId, entry);
  }

  canOverride(record: RunRecord, input: InputRequest | undefined): boolean {
    return input?.status === 'answered' && this.service.store.get<{ author: AnchorAuthor }>('decision_author', key(record.run.runId, input.inputRequestId))?.author.kind === 'agent';
  }

  private resolveProposals(matches: (proposal: Proposal) => boolean, result: unknown): void {
    for (const proposal of this.service.store.all<Proposal>('canvas_decision_proposal').filter(p => p.status === 'suggested' && matches(p))) {
      proposal.status = proposal.suggestion.kind === 'decide' && object(result) && canonicalJson(result.answers) !== canonicalJson(proposal.suggestion.decision.answers) ? 'overridden' : 'applied'; proposal.result = result;
      this.service.store.put('canvas_decision_proposal', proposal.proposalId, proposal);
      const record = this.service.store.require<RunRecord>('run', proposal.runId);
      this.message(record, proposal.proposalId, 'aimo_decision', proposal);
    }
  }

  input(record: RunRecord, inputId: string): InputRequest | undefined {
    return this.service.store.get<InputRequest>('durable_input_request', `${record.run.runId}:${inputId}`) ?? this.service.store.get<InputRequest>('deferred_input_request', `${record.run.runId}:${inputId}`) ?? (record.run.inputRequest?.inputRequestId === inputId ? record.run.inputRequest : undefined);
  }
  validateAnswers(input: InputRequest, answers: InputAnswer[]): void {
    if (new Set(answers.map(a => a.questionId)).size !== answers.length || input.questions.some(q => q.required && !answers.some(a => a.questionId === q.questionId))) fail(400, 'input_required', 'validation', 'Answer each required question exactly once.');
    for (const answer of answers) {
      assertContract('InputAnswer', answer);
      const question = input.questions.find(q => q.questionId === answer.questionId);
      if (!question || question.kind !== answer.kind || answer.kind === 'choice' && question.kind === 'choice' && !question.options.some(o => o.optionId === answer.optionId) || answer.kind === 'target' && question.kind === 'target' && !question.targets.some(t => canonicalJson(t) === canonicalJson(answer.target))) fail(400, 'input_kind_invalid', 'validation', 'Answer does not match an offered question or option.');
    }
  }

  message(record: RunRecord, identity: string, name: string, value: unknown, artifactRefs: ArtifactRef[] = []): void {
    const messageId = `canvas:${record.run.runId}:${digest(identity).slice(-24)}`;
    const message = assertContract<Message>('Message', { messageId, runId: record.run.runId, role: 'tool', text: canonicalJson(value), artifactRefs, createdAt: now(), tool: { toolCallId: messageId, name, status: 'succeeded' } });
    publishRowMessage(this.service.store, record, message);
  }
}
