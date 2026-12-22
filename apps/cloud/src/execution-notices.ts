// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { DiscoveryResult, EffectSummary, ExecutionNotice, ExecutionNoticeAction, ExecutionNoticeActionResult, OperationOrCode } from '@aimo/contracts';
import type { ExecutionRecord } from './records.js';
import { Store, digest, now } from './store.js';
import { repairableFailure } from './workflow-blockers.js';
import { targetIdentity } from './working-set.js';

/**
 * Live execution notices (yolo mode, design §2.3). A failed, unknown or unexpectedly effective execution is shown to
 * the user at once with concrete changes and only actions executable right now; the run never waits and nobody is
 * asked anything. The model receives each notice and each user action as an appended custom message.
 *
 * There is no automated undo: Rhino's generic Document.Undo cannot prove that the top undo record belongs to this
 * execution (manual edits do not advance the target generation). Notices with changes point the user at Ctrl+Z.
 */
export type NoticeActionName = ExecutionNoticeAction['action'];
export const USER_ACTION_CALL = 'user:';
/** Selecting more ids than this shows counts only (the host reports at most 200 ids per kind). */
export const VIEW_ID_LIMIT = 200;
const LABELS: Record<NoticeActionName, string> = { view_changes: '查看变化' };
/** Object event families of the host effect report; any of them unobserved means changes could have gone unseen. */
const OBJECT_KINDS = new Set(['created', 'deleted', 'modified', 'replaced', 'add', 'delete', 'replace', 'modifyattributes', 'objects']);
export interface NoticeRecord { notice: ExecutionNotice; conversationId: string; projectId: string; baseHeadline: string; authoritative: boolean; modifiedCount?: number }
/** Durable association of a user notice action with the execution that carries it (bucket `notice_action_call`, key runId:toolCallId). */
export interface NoticeActionLink { runId: string; toolCallId: string; noticeExecutionId: string; clientRequestId: string; action: NoticeActionName; requestedAt: string }
export interface ModelNoticeItem { id: string; customType: 'aimo.execution-notice' | 'aimo.user-action'; content: string }

const steps = (call: OperationOrCode) => call.kind === 'sequence' ? call.steps : [call];
const writes = (e: ExecutionRecord) => (e.readOnlySteps?.length ?? 0) < steps(e.submit.operationOrCode).length;
/** Host-observed fields a newer host adds to the effect report; absent means unknown, never zero or complete. */
type ReportedEffects = EffectSummary & { modifiedCount?: number; modifiedIds?: string[]; modifiedIdsTruncated?: boolean; unobservedKinds?: string[] };
const effectsOf = (e: ExecutionRecord): ReportedEffects | undefined => (e.result?.report?.effects ?? undefined) as ReportedEffects | undefined;
const changed = (f: ReportedEffects) => f.createdCount + f.deletedCount + (f.modifiedCount ?? 0);

/**
 * 「模型未被修改」 needs authoritative evidence: a direct report whose object coverage is explicitly complete
 * (modifiedCount present, unobservedKinds present without any object kind) with zero changes, or a report proving the
 * document was never reached. Legacy created/deleted-only zeros are not complete observation.
 */
export function provenUnchanged(e: ExecutionRecord): boolean {
  const f = effectsOf(e);
  if (e.result?.sourceEvidence !== 'router_response') return false;
  if (f) return f.countsReliable === true && typeof f.modifiedCount === 'number' && Array.isArray(f.unobservedKinds) && !f.unobservedKinds.some(kind => OBJECT_KINDS.has(String(kind).toLowerCase())) && changed(f) === 0;
  return repairableFailure(e);
}

export function noticeKind(e: ExecutionRecord, at = Date.now(), userAction = false): ExecutionNotice['kind'] | undefined {
  if (userAction || e.snapshot.dispatchState === 'suppressed') return undefined;
  // A call refused before it left the service never reached a document; its tool result already says so.
  if (e.result?.sourceEvidence === 'not_dispatched' || !e.sent) return undefined;
  const outcome = e.snapshot.outcome;
  if (outcome === 'unknown') return writes(e) && (e.result?.sourceEvidence === 'unresolved' || Date.parse(e.submit.deadlineUtc) <= at) ? 'unknown' : undefined;
  // A failed read-only call cannot have changed a document; the model already has its tool result.
  if (outcome === 'failed' || outcome === 'timed_out') return writes(e) ? 'failed' : undefined;
  const f = effectsOf(e);
  return outcome === 'succeeded' && !writes(e) && f && changed(f) > 0 ? 'unexpected_effects' : undefined;
}

export function noticeHeadline(e: ExecutionRecord, kind: ExecutionNotice['kind'], documentName?: string): string {
  if (kind === 'unknown') return '连接中断，无法确认这次写入是否生效，将先读取模型状态再继续';
  const call = e.submit.operationOrCode, subject = call.kind === 'code' ? '脚本' : '操作';
  // The host observes the document during the execution window, so edits made meanwhile in Rhino are included.
  const verb = kind === 'unexpected_effects' ? '只读' + subject + '执行期间模型发生了变化' : subject + (e.snapshot.outcome === 'timed_out' ? '执行超时' : '执行失败');
  const f = effectsOf(e);
  if (provenUnchanged(e)) return verb + (f?.rolledBack === true ? '，已在 Rhino 中自动回滚，请确认模型状态' : '，模型未被修改');
  if (!f) return verb + '，未能观测模型是否被修改';
  const where = documentName?.slice(0, 120) || '目标文档';
  // Undo guidance needs a complete, non-rolled-back record; reliable counts govern quantities only.
  const remedy = f.rolledBack === true ? '；已在 Rhino 中自动回滚，请确认模型状态' : f.undoRecordComplete === true ? '，可在 Rhino 中按 Ctrl+Z 撤销' : '，请在 Rhino 中检查这些变化';
  if (f.countsReliable !== true) return `${verb}，执行期间 ${where} 有变化但数量无法可靠统计${remedy}`;
  const parts = [f.createdCount && `新增 ${f.createdCount} 个对象`, f.deletedCount && `删除 ${f.deletedCount} 个对象`, f.modifiedCount && `修改 ${f.modifiedCount} 个对象`].filter(Boolean);
  if (!parts.length) return verb + (f.rolledBack === true ? '，已在 Rhino 中自动回滚，请确认模型状态' : '，未能确认模型是否被修改');
  return `${verb}，执行期间 ${where} ${parts.join('、')}${remedy}`;
}

export function noticeCopy(e: ExecutionRecord, kind: ExecutionNotice['kind'], documentName?: string): Pick<ExecutionNotice, 'messageCode' | 'headlineFacts'> {
  if (kind === 'unknown') return {};
  const f = effectsOf(e);
  const changeState = provenUnchanged(e) ? 'unchanged' : !f ? 'unobserved' : f.countsReliable !== true ? 'uncounted' : changed(f) > 0 ? 'observed' : 'unconfirmed';
  const headlineFacts: NonNullable<ExecutionNotice['headlineFacts']> = {
    subject: e.submit.operationOrCode.kind === 'code' ? 'script' : 'operation', timedOut: e.snapshot.outcome === 'timed_out', changeState,
    ...(documentName ? { documentName: documentName.slice(0, 120) } : {}),
    ...(f ? { remedy: f.rolledBack === true ? 'rolled_back' : f.undoRecordComplete === true ? 'undo' : 'check' } : {}),
    ...(f && changeState === 'observed' ? { createdCount: f.createdCount, deletedCount: f.deletedCount, ...(f.modifiedCount !== undefined ? { modifiedCount: f.modifiedCount } : {}) } : {}),
  };
  const messageCode = f?.rolledBack === true ? 'execution_rolled_back' : changeState === 'unchanged' ? 'execution_failed_unchanged'
    : changeState === 'uncounted' ? 'execution_changes_uncounted' : changeState === 'observed' ? 'execution_changes_observed' : 'execution_changes_unobserved';
  return { messageCode, headlineFacts };
}

export interface ViewFacts { ids: string[]; complete: boolean; admissible: boolean }
export const viewOffered = (f: ViewFacts): boolean => f.complete && f.ids.length > 0 && f.ids.length <= VIEW_ID_LIMIT && f.admissible;

/**
 * `viewAdmissible` applies the admission validation execute() applies to the select call (run live, target, auth,
 * capability, schema, working set). `delivering` is true while the run's model loop can still carry a result to the model.
 */
export interface NoticeEnvironment { store: Store; observed(deviceId: string): DiscoveryResult; viewAdmissible(e: ExecutionRecord, ids: string[]): boolean; delivering(runId: string): boolean }
export class ExecutionNotices {
  constructor(readonly env: NoticeEnvironment) {}
  private get store() { return this.env.store; }
  record(executionId: string): NoticeRecord | undefined { return this.store.get<NoticeRecord>('execution_notice', executionId); }
  link(runId: string, toolCallId: string): NoticeActionLink | undefined { return this.store.get<NoticeActionLink>('notice_action_call', runId + ':' + toolCallId); }
  /** User-initiated only when the durable association exists; a model-chosen call id cannot claim it. */
  userAction(e: ExecutionRecord): boolean { return !!this.link(e.submit.runId, e.toolCallId); }
  viewIds(e: ExecutionRecord): { ids: string[]; complete: boolean } {
    const f = effectsOf(e);
    if (!f) return { ids: [], complete: false };
    const ids = [...f.createdIds, ...(f.modifiedIds ?? [])];
    return { ids, complete: !f.createdIdsTruncated && f.createdIds.length === f.createdCount && (f.modifiedCount === undefined || !f.modifiedIdsTruncated && (f.modifiedIds?.length ?? 0) === f.modifiedCount) };
  }
  actions(e: ExecutionRecord, notice?: ExecutionNotice): ExecutionNoticeAction[] {
    if ((notice?.kind ?? noticeKind(e)) === 'unknown') return [];
    const view = this.viewIds(e);
    if (!view.complete || !view.ids.length || view.ids.length > VIEW_ID_LIMIT) return [];
    return viewOffered({ ...view, admissible: this.env.viewAdmissible(e, view.ids) }) ? [{ action: 'view_changes', label: LABELS.view_changes }] : [];
  }
  /** The notice as currently shown: its actions are recomputed so only what is executable now is offered. */
  view(record: NoticeRecord): ExecutionNotice {
    const e = this.store.get<ExecutionRecord>('execution', record.notice.executionId);
    return assertContract<ExecutionNotice>('ExecutionNotice', { ...record.notice, headline: record.baseHeadline.slice(0, 512), actions: e ? this.actions(e, record.notice) : [] });
  }
  forRun(runId: string): ExecutionNotice[] {
    return this.store.all<NoticeRecord>('execution_notice').filter(r => r.notice.runId === runId).sort((a, b) => a.notice.createdAt.localeCompare(b.notice.createdAt)).slice(-64).map(r => this.view(r));
  }
  private save(record: NoticeRecord): ExecutionNotice {
    this.store.put('execution_notice', record.notice.executionId, record);
    const notice = this.view(record);
    this.store.append(record.conversationId, 'execution.notice', notice, notice.runId, notice.executionId);
    return notice;
  }
  /** Called on every execution change; creates or updates the notice when its kind or evidence changes. Never pauses anything. */
  changed(e: ExecutionRecord): ExecutionNotice | undefined {
    const kind = noticeKind(e, Date.now(), this.userAction(e));
    if (!kind) return undefined;
    const prior = this.record(e.submit.executionId), f = effectsOf(e);
    const documentName = this.env.observed(e.submit.target.deviceId).targets.targets.find(entry => targetIdentity(entry.target) === targetIdentity(e.submit.target))?.displayName;
    const baseHeadline = noticeHeadline(e, kind, documentName);
    if (prior && prior.notice.kind === kind && prior.baseHeadline === baseHeadline && canonicalJson(prior.notice.effects ?? null) === canonicalJson(f ? this.publicEffects(f) : null) && prior.modifiedCount === f?.modifiedCount) return undefined;
    const { effects: _effects, messageCode: _messageCode, headlineFacts: _headlineFacts, ...rest } = prior?.notice ?? {} as Partial<ExecutionNotice>;
    const notice: ExecutionNotice = { ...rest, executionId: e.submit.executionId, runId: e.submit.runId, target: e.submit.target, kind, headline: baseHeadline, actions: [],
      revision: (prior?.notice.revision ?? -1) + 1, createdAt: prior?.notice.createdAt ?? now(), ...noticeCopy(e, kind, documentName), ...(f ? { effects: this.publicEffects(f) } : {}) };
    return this.save({ notice, conversationId: e.submit.conversationId, projectId: e.submit.projectId, baseHeadline, authoritative: e.result?.sourceEvidence === 'router_response', ...(f?.modifiedCount !== undefined ? { modifiedCount: f.modifiedCount } : {}) });
  }
  private publicEffects(f: ReportedEffects): EffectSummary {
    return { createdCount: f.createdCount, deletedCount: f.deletedCount, createdIds: f.createdIds, deletedIds: f.deletedIds, createdIdsTruncated: f.createdIdsTruncated, deletedIdsTruncated: f.deletedIdsTruncated };
  }
  /** Records a user action result; the notice is re-emitted with it. A repeat of the same state is a no-op. */
  actionResult(executionId: string, result: ExecutionNoticeActionResult): ExecutionNotice | undefined {
    const record = this.store.require<NoticeRecord>('execution_notice', executionId);
    const prior = record.notice.actionResults?.find(r => r.clientRequestId === result.clientRequestId);
    if (prior && canonicalJson(prior) === canonicalJson(result)) return undefined;
    const results = (record.notice.actionResults ?? []).filter(r => r.clientRequestId !== result.clientRequestId);
    record.notice = { ...record.notice, actionResults: [...results, result].slice(-16), revision: record.notice.revision + 1 };
    return this.save(record);
  }
  private delivery(runId: string): 'pending' | 'undelivered' { return this.env.delivering(runId) ? 'pending' : 'undelivered'; }
  private resultFor(link: NoticeActionLink): ExecutionNoticeActionResult | undefined {
    return this.record(link.noticeExecutionId)?.notice.actionResults?.find(r => r.clientRequestId === link.clientRequestId);
  }
  /** The execution ledger is the source of an action's outcome: it is applied on every change of the action's execution. */
  actionExecutionChanged(e: ExecutionRecord): void {
    const link = this.link(e.submit.runId, e.toolCallId);
    if (!link || e.snapshot.outcome === 'unknown') return;
    const done = e.snapshot.outcome === 'succeeded', code = e.result?.report?.code || e.snapshot.error?.code;
    this.actionResult(link.noticeExecutionId, { action: link.action, clientRequestId: link.clientRequestId, requestedAt: link.requestedAt, completedAt: now(), actionExecutionId: e.submit.executionId,
      state: done ? 'succeeded' : 'failed', modelDelivery: this.delivery(link.runId), ...(done ? {} : { messageCode: 'notice_view_changes_failed', ...(code ? { errorCode: code } : {}) }), message: done ? '已在 Rhino 中选中变化的对象' : `未能选中对象${code ? '：' + code : ''}` });
  }
  /** A refusal before any execution existed. */
  actionRefused(link: NoticeActionLink, code: string): void {
    if (this.store.get<string>('tool_call', link.runId + ':' + link.toolCallId)) return;
    this.actionResult(link.noticeExecutionId, { action: link.action, clientRequestId: link.clientRequestId, requestedAt: link.requestedAt, completedAt: now(), state: 'failed', modelDelivery: this.delivery(link.runId), messageCode: 'notice_view_changes_failed', errorCode: code, message: '未能选中对象：' + code });
  }
  /** Startup: no action stays `running` forever. Settled executions report their outcome; lost or unsettled ones say so. */
  recover(): void {
    for (const link of this.store.all<NoticeActionLink>('notice_action_call')) {
      if (this.resultFor(link)?.state !== 'running') continue;
      const executionId = this.store.get<string>('tool_call', link.runId + ':' + link.toolCallId);
      const e = executionId ? this.store.get<ExecutionRecord>('execution', executionId) : undefined;
      if (e && e.snapshot.outcome !== 'unknown') { this.actionExecutionChanged(e); continue; }
      this.actionResult(link.noticeExecutionId, { action: link.action, clientRequestId: link.clientRequestId, requestedAt: link.requestedAt, completedAt: now(), modelDelivery: this.delivery(link.runId),
        ...(e ? { state: 'unknown' as const, actionExecutionId: e.submit.executionId, message: '服务重启，这次操作的结果未知；核查后会更新' } : { state: 'failed' as const, messageCode: 'notice_action_not_dispatched_after_restart', message: '服务重启前这个操作未执行' }) });
    }
  }
  /** Marks model delivery of user-action items (ids from `modelItems`), from durable transcript entries. */
  delivered(itemIds: string[]): void {
    for (const itemId of itemIds) {
      const match = /^user-action:([^:]+):/.exec(itemId); if (!match) continue;
      const link = this.store.all<NoticeActionLink>('notice_action_call').find(l => l.clientRequestId === match[1]);
      const result = link && this.resultFor(link);
      if (result && result.state !== 'running' && result.modelDelivery !== 'delivered') this.actionResult(link.noticeExecutionId, { ...result, modelDelivery: 'delivered' });
    }
  }
  /** At run finalization: finished results the model never received are reported as such, never silently dropped. */
  undelivered(runId: string): void {
    for (const record of this.store.all<NoticeRecord>('execution_notice').filter(r => r.notice.runId === runId))
      for (const result of record.notice.actionResults ?? []) if (result.state !== 'running' && result.modelDelivery !== 'delivered') this.actionResult(record.notice.executionId, { ...result, modelDelivery: 'undelivered' });
  }
  /**
   * Model-facing items of a run, in a stable order. Each id names its exact content, so an item once delivered is never
   * rewritten: a changed notice or a finished action is a new appended message.
   */
  modelItems(runId: string): ModelNoticeItem[] {
    const items: ModelNoticeItem[] = [];
    for (const record of this.store.all<NoticeRecord>('execution_notice').filter(r => r.notice.runId === runId).sort((a, b) => a.notice.createdAt.localeCompare(b.notice.createdAt))) {
      const n = record.notice;
      const effects = n.effects ? { createdCount: n.effects.createdCount, deletedCount: n.effects.deletedCount, ...(record.modifiedCount !== undefined ? { modifiedCount: record.modifiedCount } : {}) } : 'not_observed';
      const body = { executionId: n.executionId, kind: n.kind, shownToUser: record.baseHeadline, effects,
        guidance: n.kind === 'unknown' ? 'The user sees this live; the run continues. Before redoing this write, the next write to the same document returns an observation of it.'
          : 'The user sees this live and may undo it in Rhino themselves; the run continues. Do not wait for or ask the user about it. Treat the listed changes as current document state unless a later observation shows otherwise.' };
      const id = 'notice:' + n.executionId + ':' + digest(body).slice(7, 23);
      items.push({ id, customType: 'aimo.execution-notice', content: canonicalJson({ id, ...body }) });
      for (const r of n.actionResults ?? []) {
        if (r.state === 'running') continue;
        const action = { executionId: n.executionId, action: r.action, initiatedBy: 'user', state: r.state, result: r.message, ...(r.actionExecutionId ? { actionExecutionId: r.actionExecutionId } : {}) };
        const actionId = 'user-action:' + r.clientRequestId + ':' + r.state;
        items.push({ id: actionId, customType: 'aimo.user-action', content: canonicalJson({ id: actionId, ...action }) });
      }
    }
    return items;
  }
}
