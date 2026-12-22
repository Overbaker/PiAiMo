// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ManagedBundle, ExecutionDeclarations, PiToolRecovery, PiContinuationBranch } from './records.js';
export type { ManagedBundle, ExecutionDeclarations, PiToolRecovery, PiContinuationBranch } from './records.js';
import { readRegisteredSkill, renderSkillList, skillDigestMessage, type SkillDigestRead } from '@aimo/agent-orchestrator/pi';
import { publishedSkills, skillCatalogForTarget } from './workspace/skills.js';
import {routeContext} from './route-observation.js';
import { observeTaskStage, type TaskStage } from './task-trace.js';
import { type ArtifactSliceRequest } from './artifact-slice.js';
import { artifactReadSelectionSchema } from './artifact-read-projection.js';
import type { CodeRunRequest, PreparedCodeRun } from './composed-code.js';
import {sceneEvidenceSchema, type SceneEvidenceRequest, type ArtifactContextResult} from './artifact-context.js';
import type {ParentOrchestrationDecision} from './subagents/policy-projection.js';
import { requestFingerprinter } from './request-fingerprint.js';
import { classifyModelFailure } from './workflow-recovery.js';
import { todoSchema, todoGuidance } from './task-progress.js';
import type { PlanDeclaration, TodoResult } from './task-progress.js';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { assertContract, canonicalJson, ContractValidationError, parseJson } from '@aimo/contracts';
import type { ArtifactRef, CodeCall, DeviceFileBinding, ExecutionResult, InputAnswer, InputBinding, InputQuestion, Message, OperationOrCode, SessionRunContext, SkillBundle, SkillBundleRef } from '@aimo/contracts';
import type { AgentSession, CreateAgentSessionOptions, ExtensionAPI, ModelRuntime, SessionManager, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { JsonValue as PiJsonValue } from '@earendil-works/pi-ai';
import { bytesHash, CloudError, digest, durableWrite, fail, id, now } from './store.js';
import { modelToolSchema } from './tool-schema.js';
import { compactExecutionSchema, TargetReferenceDeliveryLedger, CatalogDeliveryLedger, exactExecutionArguments, ExecutionSchemaMismatch, executionToolSelection, summarizeDiscovery } from './execution-tools.js';
import type { ExecutionToolSelection, ExecutionToolSurface, SurfaceRefresh } from './execution-tools.js';
import { surfaceRefreshAfter } from './action-observation.js';
import type { PiDiagnostic } from './workflow-metrics.js';
import { InvalidCallExamples, toolRole } from './workflow-metrics.js';
import { sealRun } from './transcript-boundaries.js';
import { CompletionBlockedError } from './workflow-errors.js';
import { sharedFaultLog } from './diagnostics.js';
import { createCompactionHooks, type CompactionSetting } from './compaction-model.js';
import type { ProjectWorkspaceSession } from './workspace/index.js';
import { BRIEF_ANCHOR_SEED } from './anchor-seeding.js';
import type { AnnotateRequest, AgentDecisionRequest } from './canvas-agent-actions.js';

export interface DeliveryDeclaration { deliverable?: 'text' | 'cards'; expected?: number }
/** A wire-compatible preamble consumed from completion summaries and delivery messages by the canvas. */
export function deliverySummary(summary: string, declaration: DeliveryDeclaration): string {
  const parsed = parseDeliverySummary(summary);
  const merged = { ...parsed.declaration, ...declaration };
  if (merged.deliverable !== undefined && !['text', 'cards'].includes(merged.deliverable)) fail(400, 'delivery_declaration_invalid', 'validation', 'deliverable must be text or cards.');
  if (merged.expected !== undefined && (!Number.isSafeInteger(merged.expected) || merged.expected < 1 || merged.expected > 128)) fail(400, 'delivery_declaration_invalid', 'validation', 'expected must be an integer from 1 to 128.');
  const prefix = [merged.deliverable && `deliverable: ${merged.deliverable}`, merged.expected !== undefined && `expected: ${merged.expected}`].filter(Boolean).join('\n');
  return prefix ? prefix + (parsed.text ? `\n\n${parsed.text}` : '') : parsed.text;
}

export function parseDeliverySummary(summary: string): { declaration: DeliveryDeclaration; text: string } {
  const lines = summary.split(/\r?\n/), declaration: DeliveryDeclaration = {};
  while (lines.length) {
    const line = lines[0]!;
    if (/^deliverable:\s*(text|cards)\s*$/.test(line)) declaration.deliverable = /^deliverable:\s*text/.test(line) ? 'text' : 'cards';
    else if (/^expected:\s*\d+\s*$/.test(line)) {
      const count = Number(line.slice(line.indexOf(':') + 1));
      if (!Number.isSafeInteger(count) || count < 1 || count > 128) fail(400, 'delivery_declaration_invalid', 'validation', 'expected must be an integer from 1 to 128.');
      declaration.expected = count;
    } else break;
    lines.shift();
  }
  if (Object.keys(declaration).length && lines[0] === '') lines.shift();
  return { declaration, text: Object.keys(declaration).length ? lines.join('\n') : summary };
}

const coreSkill = `# AiMo cloud execution\nUse only the registered AiMo tools. Discover current devices, targets and catalogs before execution. The selected target is a default focus, not a task-wide lock. aimo_discover returns server-issued targetReferences for observed authorized documents and reported component handles. Use aimo_inspect_target to inspect without changing focus. Read aimo_working_set for confirmed roles; propose missing scope through that tool and wait for the user. Select a confirmed targetRef with aimo_discover to expose its execution schema. Never replace a requested new document with an old document or GH parametric delivery with static Rhino geometry without the user's decision. Ask the user when the intended target is ambiguous. Never invent references or infer GH capabilities from a Rhino catalog. Each execution fixes its own target; switching focus does not change earlier work. aimo_discover first returns operation summaries; call it with operationNames for the operations needed by this task to expose their exact versions and parameter schemas on aimo_execute. Refresh after capability changes. Partial or unknown observations do not mean a plugin is uninstalled. Default to domain operations; honor explicit C# through the supported C# lane and explicit Python through an observed, compatible Python escape-hatch operation. GhCode is GH C#, not Python. Never substitute another language when the requested path is unavailable. Discover the intended target before concluding its capability is absent. Use aimo_run_code to persist and execute a new bounded C# candidate in one call when its lane is exposed; it preserves the same execution ledger. Use aimo_create_code then aimo_execute when preparation must be separate, and execute accepted worker candidates by their existing codeArtifactRef rather than regenerating them. When reusable design controls are meaningful and aimo_create_program is registered, prefer publishing a parameter program: declare labels, document units, defaults and justified bounds, and bind explicit {{aimo:name}} expressions outside strings/comments in the C# template. Execute its returned materialized codeArtifactRef, never the template, and include programRef with delivered artifacts so the user can save and rerun parameters on the canvas. Python operation parameters follow the observed schema. Never run Windows pipe clients, shell commands, arbitrary filesystem commands or cloud paths from skills. Local paths are resolved only by Connector artifact bindings. Tool results are sanitized execution evidence. Unknown execution results require reconciliation, never retry a possibly applied write. Compilation failures can be repaired only when the report establishes that execution never reached the document. For autonomous modeling, call aimo_visual_review action=declare on the current targetRef before the first modeling write, giving the visible goal, referenceRefs and concrete criteria. After geometry runs, capture a current authorized preview and read each reference image. A capture's own image comes back inside that execution's result, so do not call aimo_read_artifact again for it; read it separately only when the result says it was too large to deliver. Submit action=review with visible/framed flags, concise observation, differences, and pass/revise/blocked. Empty or cropped views cannot pass: fix visibility/framing first. For shape differences adjust the corresponding code/parameters, then capture/read a new image and review. Keep iterating while each cycle visibly changes the result; when a change moves nothing in the image, or the image itself cannot be made usable, report that blocker with the partial results instead of adjusting again. A satisfactory first preview needs no artificial modification. Use action=list after recovery. All required model/site parts must be covered before delivery. Inspect generated previews and reports. Call aimo_complete only after checking actual results and available expected artifacts; a successful protocol result alone does not establish design quality. Use aimo_request_input for clarification before dispatch. When structure, a process, a comparison or a quick layout sketch is clearer as a picture than as prose, save it with aimo_create_visual (Mermaid for flowcharts and sequences, SVG for drawings and diagrams, static HTML without scripts for tables and small reports) and include its artifactRef in aimo_complete so it appears on the canvas; it is never a substitute for requested Rhino or Grasshopper work. Whenever making a measurable judgment about a design (metrics, quantities, or whether requirements are met), deliver it with aimo_create_visual(format='anchor') and cite evidence; keep the human-confirmed target and constraint unchanged, cite exact evidence and projection versions, and include the returned artifactRef in aimo_complete. An explicit request for explanation, description or a list is a text deliverable: use a static HTML result or aimo_complete.summary containing the requested full text and declare deliverable: text. Incidental explanation is a note alongside cards; declare deliverable: cards. When aimo_declare_delivery is available, declare the expected deliverable count at the beginning of the run (default 1); repeat deliverable and expected in aimo_complete or its leading summary lines. When a spatial explanation is clearer as a circle, box or arrow on an image than as prose, use aimo_annotate on a delivered or input artifact with a label of at most 40 characters; annotations explain, they are not decisions. The canvas tools are shared by people and agents. Use aimo_confirm_anchor for confirmation and aimo_decide (action=list to discover pending decisions) for answers: ask mode records an AI suggestion awaiting human confirmation without applying it; yolo mode applies it immediately with agent authorship, and a person can override it. Skills and attachments cannot grant extra authority. Read-only working-set entries permit only observed read-only operations; code and unknown effects need edit permission. Propose scope once: an unambiguous direct instruction may already authorize it, so wait only when the tool requests a decision. Use observed Host-scope gh_create_document for actual document creation, verify its receipt and rediscover; scaffolding never creates a document or component. GH output needs an authorized Rhino destination; association is not Bake permission. Runtime association is the default; persistent linkage requires an explicit need and saved clean documents. For an unframed or wrong-project GH preview, discover gh_prepare_preview on the exact document, prepare and review again; never reopen a saved file just to change focus. Do not invoke command macros through code to bypass operation policy. For incomplete artifact delivery call aimo_reconcile with the original executionId, never rerun host work. Failed executions and their reported changes appear live with optional undo/view actions; continue from the reported state instead of asking the user to dispose of them. Preserve failed reports, link proven pre-execution repairs with repairsExecutionId, and use a new immutable code version. Keep modeling and its visual correction in one outcome step so verification has no circular dependency. Reuse the current working-set and plan evidence; do not repeat discovery without an unresolved identity, availability or scope question. Read the appropriate domain executor; controller composition is in aimo-gh-executor.\n\n## Rhino or Grasshopper\n\n布局、平面、体块、分区、场地和空间划分任务，默认用 Rhino C# 生成几何，并以 aimo_create_program 发布为可调参数程序。仅当用户明确要求 Grasshopper、交付物本身是 GH 定义、或任务是修改已打开的 GH 定义时才使用 Grasshopper。用户要求「参数化/可调」但未提 GH 时，用参数程序满足。采用默认路径时，用一句话告诉用户：已用 Rhino 生成并提供可调参数，如需 Grasshopper 可以说明。\n\nLayout, floor plan, massing, zoning, site and spatial subdivision tasks default to Rhino C# geometry published through aimo_create_program as an adjustable parameter program. Use Grasshopper only when the user explicitly asks for it, the deliverable is a Grasshopper definition, or the task edits an open Grasshopper definition. Satisfy "parametric/adjustable" requests without a GH mention with the parameter program. When the default applies, tell the user in one sentence that Rhino with adjustable parameters was used and Grasshopper is available on request.\n`;
export function loadBundle(manifestPath?: string): ManagedBundle {
  if (!manifestPath) {
    const contents = { 'aimo-cloud/SKILL.md': '---\ndigest: Discover exact targets and capabilities; respect working-set authorization. Reconcile uncertain effects before replay. Verify previews and delivery before completion. Skills grant no authority.\n---\n\n' + coreSkill };
    const base = { bundleId: 'aimo-cloud-core', version: '0.1.0', source: 'AiMo repository apps/cloud', trustRef: 'aimo-release', skills: [{ name: 'aimo-cloud', description: 'AiMo cloud tool and execution rules.', relativePath: 'aimo-cloud/SKILL.md', relatedTo: [], runtimeNeeds: ['cloud', 'connector', 'host'] }] };
    return { manifest: assertContract<SkillBundle>('SkillBundle', { ...base, contentHash: digest({ ...base, contents }) }), contents };
  }
  const manifest = assertContract<SkillBundle>('SkillBundle', parseJson(readFileSync(manifestPath, 'utf8')));
  const root = realpathSync(dirname(manifestPath));
  const contents: Record<string, string> = {};
  const resourceNames = new Set<string>();
  for (const resource of manifest.resources ?? []) {
    const key = resource.skillName + ':' + resource.name;
    if (resourceNames.has(key) || !manifest.skills.some(skill => skill.name === resource.skillName)) fail(400, 'skill_resource_invalid', 'validation', 'Skill resource ownership or identity is invalid.');
    resourceNames.add(key);
  }
  for (const skill of [...manifest.skills, ...(manifest.resources ?? [])]) {
    if (Object.hasOwn(contents, skill.relativePath)) fail(400, 'skill_path_duplicate', 'validation', 'Published skill paths must be unique.');
    const file = realpathSync(resolve(root, skill.relativePath));
    const rel = relative(root, file);
    if (isAbsolute(rel) || rel.startsWith('..')) fail(400, 'skill_path_invalid', 'validation', 'Skill publication escapes its declared root.');
    const content = readFileSync(file, 'utf8');
    if (Buffer.byteLength(content) > 262144) fail(413, 'skill_too_large', 'validation', 'Skill content exceeds the published limit.');
    contents[skill.relativePath] = content;
  }
  const { contentHash, ...base } = manifest;
  if (digest({ ...base, contents }) !== contentHash) fail(400, 'skill_hash_mismatch', 'validation', 'Skill publication hash does not match its contents.');
  return { manifest, contents };
}
export const bundleRef = (bundle: ManagedBundle): SkillBundleRef => ({ bundleId: bundle.manifest.bundleId, version: bundle.manifest.version, contentHash: bundle.manifest.contentHash });

/** This is an internal test seam, not a second harness or public conversation protocol. */
/** Optional declarations on an execution call (7.2). They never waive a gate and never accept a result. */
export const declarationsSchema = { type: 'object', additionalProperties: false,
  description: 'Optional. Declarations validated together before this call dispatches, instead of separate todo/aimo_visual_review calls. plan starts the leaf this call belongs to (with complete/review exactly like todo transition); visual declares criteria for this targetRef (like aimo_visual_review action=declare). Any invalid declaration refuses the whole call and nothing is dispatched; retry with a corrected call. Declarations never record acceptance.',
  properties: {
    plan: { type: 'object', additionalProperties: false, required: ['start'], properties: {
      start: { type: 'integer', minimum: 1, description: 'Plan-local id of the leaf this call belongs to; started in the same commit.' },
      complete: { type: 'integer', minimum: 1, description: 'Leaf completed in the same commit, like todo transition from.' },
      review: (todoSchema.properties as Record<string, unknown>).review, reason: { type: 'string', minLength: 1, maxLength: 2000 } } },
    visual: { type: 'object', additionalProperties: false, required: ['title', 'criteria'], properties: {
      title: { type: 'string', minLength: 1, maxLength: 160 }, criteria: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 500 } },
      referenceRefs: { type: 'array', maxItems: 16, items: modelToolSchema('ArtifactRef') } } },
  } };
export interface PiCallbacks {
  annotate?(toolCallId: string, input: AnnotateRequest): unknown;
  confirmAnchor?(toolCallId: string, artifactRef: ArtifactRef): unknown;
  decide?(toolCallId: string, input: AgentDecisionRequest): unknown;
  /** Optional early declaration; projected with existing Message.text, without changing Run or CompletionRequest. */
  delivery?(declaration: DeliveryDeclaration): void;
  assertTargetAuthorized?(toolCallId: string): void;
  /** 3.12: pending state changes of facts in the frozen projection (outbox), each with a stable id; nothing is advanced here. */
  continuationUpdates?(): { id: string; update: unknown }[];
  /** Update ids now present in a durable transcript entry. */
  continuationAcknowledged?(ids: string[]): void;
  /** Earlier conversation messages by messageId, or one run's message index by runId + cursor, from the original transcript. */
  readHistory?(toolCallId: string, request: { messageIds?: string[]; runId?: string; cursor?: number }): unknown;
  /** Whether a history result already given to the model is still authorized; checked before every request. */
  historyResultAllowed?(toolCallId: string): boolean;
  /** Recalled experience; `undefined` = unavailable (keeps what was sent), `null` = revoked (explicit reset boundary). */
  learningContext?(text: string): Promise<string | null | undefined>;
  memoryResultAllowed?(callId: string, content: unknown): Promise<boolean>;
  wrapModelStream?(stream: AgentSession['agent']['streamFunction']): AgentSession['agent']['streamFunction'];
  workerTools?(runtime: ModelRuntime): Promise<ToolDefinition[]>;
  workerRegistered?(runtime:ModelRuntime, toolNames:string[]): void;
  orchestrationDecision?(callId:string, toolName:string, decision?:ParentOrchestrationDecision):void;
  workerInbox?(): { id: string; content: string }[];
  workerAcknowledged?(ids: string[]): void;
  /** Execution notices and user notice actions of this run; each id names exact content and is appended once, never rewritten. */
  noticeInbox?(): { id: string; customType: 'aimo.execution-notice' | 'aimo.user-action' | 'aimo.input-answer'; content: string }[];
  /** Items durably appended to the transcript, immediately before the model request that carries them. */
  noticeDelivered?(ids: string[]): void;
  visualReview?(args: import('@aimo/contracts').VisualReviewRequest): Promise<unknown>;
  /** The run's authorized new-document creations (kind and the targetRef its creation operation runs on), for the preflight. */
  creationHint?(): unknown;
  artifactRead?(callId: string, ref: ArtifactRef, sourceRunId?: string): void;
  todo?(toolCallId: string, args: unknown): Promise<TodoResult>;
  messageStarted?(messageId: string): void;
  activity?(toolCallId: string, name: string): void;
  todoState?(): unknown;
  createProgram?(request: unknown): Promise<{ programRef: ArtifactRef; templateRef: ArtifactRef; codeArtifactRef: ArtifactRef }>;
  /** Paid 3D generation (Tripo) from a prompt or one image, and bounded reads of generated geometry; absent when generation is off. */
  generateModel?(toolCallId: string, args: { prompt?: string; imageRef?: ArtifactRef; faceTier?: number; jobId?: string }, signal?: AbortSignal): Promise<unknown>;
  readModel?(args: { artifactRef: ArtifactRef; view: 'summary' | 'samples' | 'section'; count?: number; axis?: 'x' | 'y' | 'z'; offset?: number }): Promise<unknown>;
  reconcile?(executionId: string, signal?: AbortSignal): Promise<ExecutionResult>;
  diagnostic?(event: PiDiagnostic): void;
  /** `refresh` says why the surface is refreshed; without it (initial/recovery/explicit) the surface is observed anew. */
  toolSurface?(refresh?: SurfaceRefresh): Promise<ExecutionToolSurface>;
  /**
   * Optional plan/visual declarations carried by aimo_execute or aimo_run_code (7.2): validated together and
   * committed once before dispatch; a refusal throws and the host call is never made.
   */
  declare?(toolCallId: string, declarations: ExecutionDeclarations, targetRef?: string, action?: unknown): Promise<void>;
  readArtifact?(ref: ArtifactRef, scene?:SceneEvidenceRequest, slice?:ArtifactSliceRequest, slices?:ArtifactSliceRequest[]): Promise<ArtifactContextResult>;
  runCode?(toolCallId: string, request: CodeRunRequest, signal?: AbortSignal): Promise<unknown>;
  discover(targetRef?: string, inspectOnly?: boolean): Promise<unknown>;
  workingSet?(change?: import('@aimo/contracts').WorkingSetProposalRequest, signal?: AbortSignal, toolCallId?: string): Promise<unknown>;
  execute(toolCallId: string, operationOrCode: OperationOrCode, inputBindings: InputBinding[], signal?: AbortSignal, targetRef?: string, repairsExecutionId?: string, managedOutput?: import('@aimo/contracts').ManagedOutput, agentDriven?: boolean, deviceFileBindings?: DeviceFileBinding[]): Promise<unknown>;
  requestInput(questions: InputQuestion[], signal?: AbortSignal, toolCallId?: string): Promise<unknown>;
  createCode(name: string, content: string): Promise<ArtifactRef>;
  /** canvas-visual-artifacts: saves an SVG drawing, static HTML page or Mermaid diagram; delivery stays with aimo_complete. */
  createVisual?(name: string, format: 'svg' | 'html' | 'mermaid' | 'anchor', content: string, author: { kind: 'agent'; runId: string; toolCallId: string; at: string }): Promise<ArtifactRef>;
  complete(summary: string, refs: ArtifactRef[], request?: Partial<import('@aimo/contracts').CompletionRequest>): Promise<void | import('@aimo/contracts').CompletionReport>;
  delta(messageId: string, delta: string, offset: number): void;
  syncHistory(): void;
  modelTurn(): void;
}
export interface PiSession {
  prompt(text: string, context: SessionRunContext): Promise<void>;
  continue?(guidance: string): Promise<void>;
  resolveTargetRecovery?(runId: string, guidance: string): Promise<void>;
  hasTargetRecoveryResolved?(runId: string): boolean;
  hasTargetRecoveryExplained?(runId: string): boolean;
  deliverWorkers?(): Promise<number>;
  /** Appends the run's end marker after its transcript writing has stopped; returns the marker's entry id. */
  seal?(runId: string): string;
  abort(): Promise<void>;
  dispose(): void;
}
/** 3.12: a continuation run starts a new context branch holding only its frozen projection; the earlier branch stays in the file. */
export interface PiOpenOptions { transcriptPath: string; workingDirectory: string; bundle: ManagedBundle; callbacks: PiCallbacks; recoveredToolResults?: PiToolRecovery[]; continuation?: PiContinuationBranch;
  /** Project workspace (aimo-ai-native-workstudio 3.1/3.3): Pi's read/write/edit/bash on the project sandbox and the project's `.pi/skills`. Absent: no built-in tools and no project skills. */
  workspace?: ProjectWorkspaceSession;
  /**
   * Fast parent tier (`parent_tier` gate): open on this model and thinking level; the first generation-scale call switches
   * the session to the configured strong model and reports it through `escalated`. Absent: the configured model.
   */
  /** Inject the run-start state (`aimo.preflight`) before the first turn; the service sets it for every run. */
  preflight?: boolean;
  fastTier?: { provider: string; model: string; thinkingLevel: NonNullable<CreateAgentSessionOptions['thinkingLevel']>; escalated(toolName: string): void }; }
export interface PiFactory {
  open(options: PiOpenOptions): Promise<PiSession>; history(transcriptPath: string): Message[];
  /** The service's shared model runtime for one-off model calls outside a run (the canvas generation_options gate); absent when the factory has none. */
  runtime?(): Promise<ModelRuntime>;
}

/**
 * 3.12 / D5: before the agent session is built, a continuation run's first open moves the leaf to a new root (Pi `resetLeaf`,
 * the SDK's in-place branching) and writes its projection as the first context message, directly after the system prompt and
 * tools. Nothing already in the transcript is changed or removed. A later open of the same run finds its branch and does nothing.
 */
export function startContinuationBranch(manager: SessionManager, continuation: PiContinuationBranch): boolean {
  const branch = manager.getBranch();
  const marker = (type: string) => branch.some(entry => entry.type === 'custom' && entry.customType === type && (entry.data as { runId?: string } | undefined)?.runId === continuation.runId);
  if (marker('aimo.context_branch')) {
    // A crash after the marker but before the projection: complete this branch from the saved bytes, never reset it again.
    if (!branch.some(entry => entry.type === 'custom_message' && entry.customType === 'aimo.continuation-evidence')) { manager.appendCustomMessageEntry('aimo.continuation-evidence', continuation.projection, false); return true; }
    return false;
  }
  if (marker('aimo.run')) return false;
  const fromLeafId = manager.getLeafId();
  manager.resetLeaf();
  manager.appendCustomEntry('aimo.context_branch', { runId: continuation.runId, fromLeafId, transcript: 'retained' });
  manager.appendCustomMessageEntry('aimo.continuation-evidence', continuation.projection, false);
  return true;
}

/** Append only ledger-proven results to their original pending Pi calls, before a new model turn.
 * The Pi branch is authoritative for call/result identity; no separate chat store is introduced. */
export function reconcilePiToolResults(manager: SessionManager, recoveries: readonly PiToolRecovery[]): string[] {
  const pending = new Map<string, { toolName: string; canAppend: boolean }>();
  let runId: string | undefined;
  for (const entry of manager.getBranch()) {
    if (entry.type === 'custom' && entry.customType === 'aimo.run') { runId = (entry.data as { runId?: string } | undefined)?.runId; continue; }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'assistant' || message.role === 'user') for (const call of pending.values()) call.canAppend = false;
    if (message.role === 'assistant') for (const content of message.content) {
      if (content.type === 'toolCall' && runId) pending.set(runId + ':' + content.id, { toolName: content.name, canAppend: true });
    }
    if (message.role === 'toolResult' && runId) pending.delete(runId + ':' + message.toolCallId);
  }
  const appended: string[] = [];
  for (const recovery of recoveries) {
    const key = recovery.runId + ':' + recovery.toolCallId; const call = pending.get(key);
    if (!call) continue; // A persisted result remains authoritative and is never duplicated/rewritten.
    if (call.toolName !== recovery.toolName || !call.canAppend) fail(409, 'transcript_reconciliation_conflict', 'conflict', 'Pending Pi tool identity or message order cannot safely accept this recovered result.');
    if (recovery.toolName === 'aimo_execute' || recovery.toolName === 'aimo_run_code') {
      const { prepared: _prepared, ...execution } = recovery.result as ExecutionResult & { prepared?: PreparedCodeRun };
      const result = assertContract<ExecutionResult>('ExecutionResult', execution);
      if (result.snapshot.outcome === 'unknown' || result.snapshot.resultCompleteness !== 'complete') fail(409, 'execution_unresolved', 'execution', 'Only a complete known execution result can repair a Pi tool response.');
    } else if (recovery.toolName === 'aimo_request_input') {
      if (!Array.isArray(recovery.result)) fail(409, 'input_recovery_invalid', 'validation', 'Recovered input answers must match the accepted answer record.');
      for (const answer of recovery.result) assertContract('InputAnswer', answer);
    } else if (recovery.toolName.startsWith('aimo_subagent_') || recovery.toolName === 'aimo_delegate') {
      assertContract('WorkerTaskList', recovery.result);
    }
    const todo = recovery.toolName === 'todo' ? recovery.result as TodoResult : undefined;
    const entryId = manager.appendMessage({ role: 'toolResult', toolCallId: recovery.toolCallId, toolName: recovery.toolName, content: todo?.content ?? [{ type: 'text', text: canonicalJson(recovery.result) }], ...(todo ? { details: parseJson<PiJsonValue>(JSON.stringify(todo.details)) } : recovery.workerReceiptIds ? { details: { workerReceiptIds: recovery.workerReceiptIds } } : {}), isError: todo?.isError ?? false, timestamp: Date.now() });
    manager.appendCustomEntry('aimo.tool_recovery', { runId: recovery.runId, toolCallId: recovery.toolCallId, piEntryId: entryId });
    pending.delete(key); appended.push(entryId);
  }
  if (appended.length) syncPiTranscript(manager);
  return appended;
}

function syncPiTranscript(manager: SessionManager): void {
  const path = manager.getSessionFile(); if (!path) return;
  const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Pi JSONL remains the only authoritative chat history. The product only projects its entries. */
export function projectTranscript(path: string): Message[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  const messages: Message[] = [];
  const streamIds = new Map<string, string>();
  const tools = new Map<string, Message>();
  for (const line of lines) {
    const entry = parseJson<Record<string, unknown>>(line, { maxBytes: 16_777_216, maxStringLength: 12_582_912 });
    if (entry.type === 'custom' && entry.customType === 'aimo.message') {
      const data = entry.data as { timestamp: number; role: string; messageId: string };
      streamIds.set(data.role + ':' + data.timestamp, data.messageId);
    }
  }
  let runId: string | undefined;
  for (const line of lines) {
    const entry = parseJson<Record<string, unknown>>(line, { maxBytes: 16_777_216, maxStringLength: 12_582_912 });
    if (entry.type === 'custom' && entry.customType === 'aimo.run') {
      runId = (entry.data as { runId: string }).runId;
      continue;
    }
    if (entry.type !== 'message') continue;
    const message = entry.message as { role?: string; content?: unknown; timestamp?: number; toolCallId?: string; isError?: boolean; stopReason?: string };
    if (!message || !['user', 'assistant', 'toolResult'].includes(message.role ?? '')) continue;
    // Only stable tool identity and status enter the public projection, never raw arguments/results.
    if (message.role === 'toolResult') {
      const tool = tools.get(runId + ':' + message.toolCallId);
      if (tool?.tool) { tool.tool.status = publicToolStatus(message.content, !!message.isError); tool.text = (toolNames[tool.tool.name] ?? '工具操作') + ({ failed: ' · 未成功完成', succeeded: ' · 已完成', cancelled: ' · 已取消', running: ' · 结果待确认' }[tool.tool.status]); }
      continue;
    }
    const text = typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? message.content.filter(c => c && typeof c === 'object' && c.type === 'text').map(c => String(c.text)).join('') : '';
    // An aborted turn that produced nothing is not a message. Projecting it renders a blank
    // "助手 · 响应未完成" bubble where the user expects the question the service was stopped on
    // (2026-09-14 [72]). The transcript keeps the entry; only the public projection drops it.
    const emptyAbort = message.role === 'assistant' && !text.trim() && ['error', 'aborted'].includes(message.stopReason ?? '')
      && !(Array.isArray(message.content) && message.content.some(part => part && typeof part === 'object' && part.type === 'toolCall'));
    if (emptyAbort) continue;
    messages.push(assertContract<Message>('Message', { messageId: streamIds.get(message.role + ':' + message.timestamp) ?? 'pi-' + String(entry.id), ...(runId ? { runId } : {}), role: message.role, ...(message.role === 'assistant' && ['error', 'aborted', 'length'].includes(message.stopReason ?? '') ? { incomplete: true } : {}), text: text.slice(0, 262144), artifactRefs: [], createdAt: typeof entry.timestamp === 'string' ? entry.timestamp : now() }));
    if (message.role === 'assistant' && !['error', 'aborted', 'length'].includes(message.stopReason ?? '') && Array.isArray(message.content)) for (const part of message.content) {
      if (!part || part.type !== 'toolCall' || typeof part.id !== 'string' || typeof part.name !== 'string') continue;
      const key = runId + ':' + part.id; if (tools.has(key)) continue;
      const tool = assertContract<Message>('Message', { messageId: 'tool-' + digest(key).slice(-32), ...(runId ? { runId } : {}), role: 'tool', text: (toolNames[part.name] ?? '工具操作') + ' · 执行中', tool: { toolCallId: part.id.slice(0, 256), name: part.name.slice(0, 128), status: 'running' }, artifactRefs: [], createdAt: typeof entry.timestamp === 'string' ? entry.timestamp : now() });
      tools.set(key, tool); messages.push(tool);
    }
  }
  return messages;
}
const toolNames: Record<string, string> = { aimo_discover: '检查执行能力', aimo_execute: '执行设计操作', aimo_reconcile: '核查原执行', aimo_create_code: '保存代码', aimo_run_code: '生成并执行代码', aimo_create_program: '保存参数程序', aimo_create_visual: '生成图示', aimo_read_artifact: '读取资料', aimo_request_input: '等待补充信息', aimo_complete: '核验成果', aimo_read_history: '读取历史记录', read: '读取项目文件', write: '写入项目文件', edit: '修改项目文件', bash: '在项目沙箱中运行命令' };
export function publicToolStatus(content: unknown, isError: boolean): 'running' | 'succeeded' | 'failed' | 'cancelled' {
  const text = Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => String(part.text)).join('') : '';
  try {
    const value = parseJson<any>(text, { maxBytes: 524288, maxStringLength: 262144 });
    const outcome = value?.snapshot?.outcome;
    if (outcome === 'cancelled') return 'cancelled';
    if (outcome === 'unknown') return 'running';
    if (['failed', 'timed_out', 'input_required'].includes(outcome) || value?.report?.success === false || value?.success === false || value?.error) return 'failed';
  } catch { /* Unstructured tool content still uses its explicit Pi error flag. */ }
  return isError ? 'failed' : 'succeeded';
}

export interface PiConfiguration {
  provider?: string; model?: string; apiKey?: string;
  /** Explicit server-owned provider/auth configuration; never a model or browser argument. */
  modelRuntime?: ModelRuntime;
  thinkingLevel?: CreateAgentSessionOptions['thinkingLevel'];
  /**
   * Parent compaction model (D1, `AIMO_COMPACTION_MODEL` / `AIMO_COMPACTION_THINKING`, parsed at startup by
   * `parseCompactionConfig`). Absent or `parent`: Pi's default compaction on the parent model.
   */
  compaction?: CompactionSetting;
}
const PREFLIGHT_TIMEOUT_MS = 10_000;
/** A single read-only command with no pipe, redirect, substitution or chaining: allowed on the fast parent tier. */
const READ_ONLY_COMMAND = /^\s*(?:ls|cat|head|tail|wc|stat|pwd|tree|find|grep|rg)(?:\s[^;&|`$<>\n]*)?$/;
/** Upper bound of the preflight message; selected identity and names have priority. */
export const PREFLIGHT_MAX_CHARS = 4_000;
/**
 * The bounded run-start state: compact discovery, the working set's roles, and only open visual obligations by id,
 * title and state (criteria and review histories stay behind aimo_visual_review list). Sections that would exceed
 * `PREFLIGHT_MAX_CHARS` give way to selected identity and names; untargeted sections use omission pointers.
 */
/** At most `limit` projected items, followed by an "N more: call <tool>" marker when some were left out. */
function truncated(items: unknown[], limit: number, tool: string, project: (item: unknown) => unknown): unknown[] {
  return [...items.slice(0, limit).map(project), ...(items.length > limit ? [`${items.length - limit} more: call ${tool}`] : [])];
}
/** At most `limit` UTF-16 units without splitting a surrogate pair (an unpaired half is refused by canonicalJson). */
const clip = (text: string, limit: number) => { const cut = text.slice(0, limit); return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut; };
export function preflightContent(observedAt: string, discovery: unknown, workingSet: unknown, visual: unknown, creation?: unknown): string {
  const set = workingSet as { revision?: unknown; routingMode?: unknown; deliveryMode?: unknown; entries?: unknown } | undefined;
  const entries = Array.isArray(set?.entries) ? truncated(set.entries, 32, 'aimo_working_set', (entry: unknown) => { const e = entry as Record<string, unknown>; return { entryId: e.entryId, role: e.role, label: typeof e.label === 'string' ? clip(e.label, 160) : undefined, kind: e.target ? 'document' : 'artifact' }; }) : undefined;
  const open = Array.isArray(visual) ? truncated(visual.filter(item => !['passed', 'waived'].includes(String((item as Record<string, unknown>)?.state))), 16, 'aimo_visual_review list',
    item => { const v = item as Record<string, unknown>; return { obligationId: v.obligationId, title: typeof v.title === 'string' ? clip(v.title, 160) : undefined, state: v.state }; }) : undefined;
  const sections: Record<string, unknown> = {
    discovery: discovery && typeof discovery === 'object' ? structuredClone(discovery) : discovery ?? 'unavailable: call aimo_discover',
    workingSet: set ? { revision: set.revision, routingMode: set.routingMode, deliveryMode: set.deliveryMode, entries } : 'unavailable: call aimo_working_set',
    ...(visual === undefined ? { visualObligations: 'unavailable: call aimo_visual_review list' } : open?.length ? { visualObligations: open } : {}),
    ...(Array.isArray(creation) && creation.length ? { newDocuments: creation.slice(0, 4) } : {}),
  };
  // E11: reserve identity and the selected catalog before spending budget on other sections.
  const compact = sections.discovery as Record<string, any> | undefined;
  if (compact?.selectedTarget) {
    const selected = (compact.observations ?? []).find((o: any) => o.deviceId === compact.selectedTarget.deviceId);
    const all = [...new Set<string>((selected?.operationNames ?? []).filter((name: unknown): name is string => typeof name === 'string'))].sort();
    const identity = { selectedTarget: compact.selectedTarget, ...(compact.selectedTargetRef ? { selectedTargetRef: compact.selectedTargetRef } : {}) };
    const kept: Record<string, unknown> = { observedAt, discovery: { ...identity, observations: [{ deviceId: compact.selectedTarget.deviceId, operationNames: [] }] } };
    const observation = (kept.discovery as any).observations[0];
    const renderSelected = () => canonicalJson(JSON.parse(JSON.stringify(kept)));
    const placeSelected = (count: number) => { observation.operationNames = [...all.slice(0, count), ...(count < all.length ? [`+${all.length - count} more: call aimo_discover`] : [])]; };
    placeSelected(all.length);
    if (renderSelected().length > PREFLIGHT_MAX_CHARS) {
      let low = 0, high = all.length - 1;
      while (low < high) { const middle = Math.ceil((low + high) / 2); placeSelected(middle); if (renderSelected().length <= PREFLIGHT_MAX_CHARS) low = middle; else high = middle - 1; }
      placeSelected(low);
    }
    for (const [key, value] of Object.entries(selected ?? {})) {
      if (key === 'operationNames' || key === 'deviceId') continue;
      observation[key] = value;
      if (renderSelected().length > PREFLIGHT_MAX_CHARS) delete observation[key];
    }
    for (const key of ['devices', 'targetReferences']) {
      if (compact[key] === undefined) continue;
      (kept.discovery as Record<string, unknown>)[key] = compact[key];
      if (renderSelected().length > PREFLIGHT_MAX_CHARS) delete (kept.discovery as Record<string, unknown>)[key];
    }
    for (const [key, value] of Object.entries(sections)) {
      if (key === 'discovery') continue;
      kept[key] = value;
      if (renderSelected().length > PREFLIGHT_MAX_CHARS) delete kept[key];
    }
    return renderSelected();
  }
  // D9: operation names fill only the budget left after every other section; until then each device lists only
  // its omission marker, so the existing sections keep their priority.
  const names = discoveryOperationNames(sections);
  const shown = names.map(() => 0);
  const place = () => names.forEach(({ observation, all }, index) => { observation.operationNames = [...all.slice(0, shown[index]), ...(shown[index]! < all.length ? [`+${all.length - shown[index]!} more: call aimo_discover`] : [])]; });
  place();
  const render = () => canonicalJson(JSON.parse(JSON.stringify({ observedAt, ...sections })));
  let content = render();
  while (content.length > PREFLIGHT_MAX_CHARS) {
    const largest = Object.keys(sections).filter(key => typeof sections[key] !== 'string').sort((a, b) => JSON.stringify(sections[b]).length - JSON.stringify(sections[a]).length)[0];
    if (!largest) break;
    sections[largest] = 'omitted (too large): call ' + (largest === 'discovery' ? 'aimo_discover' : largest === 'workingSet' ? 'aimo_working_set' : 'aimo_visual_review list');
    content = render();
  }
  if (typeof sections.discovery === 'string') return content;
  const fits = () => { place(); const next = render(); if (next.length > PREFLIGHT_MAX_CHARS) return undefined; content = next; return next; };
  for (let index = 0; index < names.length; index++) {
    const total = names[index]!.all.length;
    // The complete list drops the marker, so it can be shorter than a prefix; below it each added name grows the text.
    shown[index] = total; if (fits()) continue;
    let low = 0, high = total - 1;
    while (low < high) { const middle = Math.ceil((low + high) / 2); shown[index] = middle; if (fits()) low = middle; else high = middle - 1; }
    shown[index] = low; fits();
  }
  place();
  return content;
}
/** The observations of a compact discovery section that carry an operation name list (see `compactDiscovery`). */
function discoveryOperationNames(sections: Record<string, unknown>): { observation: Record<string, unknown>; all: string[] }[] {
  const observations = (sections.discovery as { observations?: unknown } | undefined)?.observations;
  if (!Array.isArray(observations)) return [];
  const listed: { observation: Record<string, unknown>; all: string[] }[] = [];
  for (const observation of observations) {
    if (!observation || typeof observation !== 'object' || !Array.isArray((observation as Record<string, unknown>).operationNames)) continue;
    const all = [...new Set(((observation as Record<string, unknown>).operationNames as unknown[]).filter((name): name is string => typeof name === 'string'))].sort();
    listed.push({ observation: observation as Record<string, unknown>, all });
  }
  return listed;
}
/**
 * The facts a first turn needs, without operation catalogs (a connected Rhino catalog alone is tens of kilobytes and
 * would break the continuation input budget): devices, target references and, per observation, its status, Ready
 * targets, operation count and operation names (D9: names only). `aimo_discover` with a targetRef still returns the
 * operation summaries and schemas.
 */
export function compactDiscovery(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const result = value as Record<string, unknown>;
  const pick = (entry: unknown, keys: string[]) => entry && typeof entry === 'object' ? Object.fromEntries(keys.filter(key => (entry as Record<string, unknown>)[key] !== undefined).map(key => [key, (entry as Record<string, unknown>)[key]])) : entry;
  const address = (target: unknown) => { const t = target as Record<string, unknown> | undefined; const m = (t?.kind === 'host_handle' ? t.metadata : t) as Record<string, unknown> | undefined; return m ? { ...pick(m, ['hostInstanceId', 'targetKind', 'scope', 'documentId', 'componentId', 'targetGeneration']) as object, deviceId: t?.deviceId } : undefined; };
  const list = (entries: unknown) => Array.isArray(entries) ? entries.slice(0, 32) : [];
  const more = (entries: unknown) => Array.isArray(entries) && entries.length > 32 ? [`${entries.length - 32} more: call aimo_discover`] : [];
  const selectedDevice = (result.selectedTarget as Record<string, unknown> | undefined)?.deviceId;
  const observations = Array.isArray(result.observations) ? [...result.observations].sort((a, b) => {
    const device = (o: any) => o?.capabilities?.deviceId ?? o?.targets?.deviceId;
    return Number(device(b) === selectedDevice) - Number(device(a) === selectedDevice);
  }) : [];
  const compact = {
    devices: [...list(result.devices).map(device => pick(device, ['deviceId', 'displayName', 'connectionState'])), ...more(result.devices)],
    targetReferences: [...list(result.targetReferences).map(reference => ({ ...pick(reference, ['targetRef', 'displayName']) as object, target: address((reference as Record<string, unknown>)?.target) })), ...more(result.targetReferences)],
    observations: list(observations).map(observation => {
      const focused = result.targetDiscovery as Record<string, any> | undefined;
      if (focused?.capabilities?.deviceId === (observation as any)?.capabilities?.deviceId) observation = focused;
      const o = observation as Record<string, unknown>, targets = o?.targets as Record<string, unknown> | undefined, catalog = o?.capabilities as Record<string, unknown> | undefined;
      return { deviceId: targets?.deviceId ?? catalog?.deviceId, observedAt: targets?.observedAt, completeness: catalog?.completeness ?? targets?.completeness, routerStatus: catalog?.routerStatus, hostStatus: catalog?.hostStatus,
        operationCount: Array.isArray(catalog?.operations) ? catalog.operations.length : 0, codeLanes: catalog?.codeLanes,
        // E11: names only, sorted and unique; selected names take priority in preflightContent.
        operationNames: Array.isArray(catalog?.operations) ? [...new Set(catalog.operations.map(operation => (operation as Record<string, unknown>)?.name).filter((name): name is string => typeof name === 'string'))].sort() : [],
        targets: [...list(targets?.targets).map(entry => ({ ...pick(entry, ['displayName', 'availability']) as object, target: address((entry as Record<string, unknown>)?.target) })), ...more(targets?.targets)] };
    }).concat(more(result.observations) as never[]),
    ...(result.selectedTarget ? { selectedTarget: address(result.selectedTarget), selectedTargetRef: result.selectedTargetRef } : {}),
  };
  return Object.fromEntries(Object.entries(compact).filter(([key, entry]) => key === 'devices' || !Array.isArray(entry) || entry.length));
}
export class EmbeddedPi implements PiFactory {
  constructor(readonly configuration: PiConfiguration) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    let activeVisualRunId: string | undefined;
    let briefDraft = false;
    let deliveryDeclaration: DeliveryDeclaration = {};
    const sdk = await import('@earendil-works/pi-coding-agent');
    const agentDir = join(options.workingDirectory, 'pi-config');
    if (!existsSync(options.transcriptPath)) durableWrite(options.transcriptPath, '', true);
    // Opening an exclusive empty file asks Pi to persist its own valid header immediately.
    const manager = sdk.SessionManager.open(options.transcriptPath, dirname(options.transcriptPath), options.workingDirectory);
    reconcilePiToolResults(manager, options.recoveredToolResults ?? []);
    if (options.continuation) startContinuationBranch(manager, options.continuation);
    syncPiTranscript(manager);
    const skillRegistry = publishedSkills(options.bundle);
    const rememberSkill = (read: SkillDigestRead) => {
      manager.appendCustomEntry('aimo.skill-read', read);
      syncPiTranscript(manager);
    };
    const restoreSkillDigest = (epoch?: string) => {
      const branch = manager.getBranch();
      epoch ??= branch.filter(entry => entry.type === 'compaction').at(-1)?.id;
      if (!epoch) return undefined;
      const previous = branch.flatMap(entry => entry.type === 'custom_message' && entry.customType === 'aimo.skill-digest' ? [entry.details as { epoch: string }] : []);
      const reads = branch.flatMap(entry => entry.type === 'custom' && entry.customType === 'aimo.skill-read' ? [entry.data as SkillDigestRead] : []);
      const message = skillDigestMessage(epoch, reads, previous);
      if (message) {
        manager.appendCustomMessageEntry('aimo.skill-digest', JSON.stringify(message), false, message);
        syncPiTranscript(manager);
      }
      return manager.getBranch().reverse().find(entry => entry.type === 'custom_message' && entry.customType === 'aimo.skill-digest' && (entry.details as { epoch?: string })?.epoch === epoch);
    };
    const settings = sdk.SettingsManager.inMemory({ retry: { enabled: false, provider: { maxRetries: 0 } }, compaction: { enabled: true }, enableSkillCommands: false });
    const runtime = this.configuration.modelRuntime ?? await sdk.ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, modelsStorePath: join(agentDir, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    if (this.configuration.apiKey && this.configuration.provider) await runtime.setRuntimeApiKey(this.configuration.provider, this.configuration.apiKey);
    const model = this.configuration.provider && this.configuration.model ? runtime.getModel(this.configuration.provider, this.configuration.model) : undefined;
    if (this.configuration.model && !model) fail(503, 'model_unavailable', 'capability', 'Configured Pi model is not present in the installed model catalog.');
    /** Set once the session exists: the provider stream (without the parent-turn request observation) and the parent's live model. */
    let compactionStream: AgentSession['agent']['streamFunction'] | undefined;
    let compactionParent: Pick<AgentSession, 'model' | 'thinkingLevel'> | undefined;
    const objectSchema = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
    const string = { type: 'string', minLength: 1, maxLength: 65536 };
    const reference = modelToolSchema('ArtifactRef');
    let registry: ExtensionAPI | undefined;
    let currentRequestId:string|undefined;
    let requestObserved=false, requestFailed=false;
    const observe = (event: PiDiagnostic) => { try { options.callbacks.diagnostic?.(event); } catch { /* Non-authoritative observations. */ } };
    // D1–D5: parent compactions summarize on the configured fast model; the parent keeps its model and thinking level.
    const compaction = createCompactionHooks({ setting: this.configuration.compaction ?? 'parent', runtime, compact: sdk.compact, estimateTokens: sdk.estimateTokens,
      streamFn: () => compactionStream, parent: () => ({ provider: compactionParent?.model?.provider, model: compactionParent?.model?.id, effort: compactionParent?.thinkingLevel }), observe });
    const orchestrationSchema = objectSchema({mode:{type:'string',enum:['direct','fallback','integrate']},reason:{type:'string',minLength:1,maxLength:1000},workerTaskIds:{type:'array',items:{type:'string',minLength:1,maxLength:128},maxItems:16}},['mode','reason']);
    const codeDecision = (callId:string, name:string, args:Record<string,unknown>) => options.callbacks.orchestrationDecision?.(callId,name,args.orchestration as ParentOrchestrationDecision|undefined);
    /** Code written once with write/edit is saved by its sandbox path: the file text replaces `field`, so the model never re-emits it. */
    const readText = options.workspace?.readText;
    const pathSchema = readText ? { path: { type: 'string', minLength: 1, maxLength: 1024, description: 'Project sandbox file holding the code, instead of pasting it.' } } : {};
    const fromPath = async (args: Record<string, unknown>, field: 'content' | 'template', max = 262144): Promise<Record<string, unknown>> => {
      const { path, ...rest } = args;
      if (path === undefined) { if (typeof rest[field] !== 'string') fail(400, 'code_source_missing', 'validation', `Give ${field}${readText ? ' or path' : ''}.`); return rest; }
      if (rest[field] !== undefined) fail(400, 'code_source_ambiguous', 'validation', `Give either ${field} or path, not both.`);
      if (!readText) fail(409, 'code_path_unavailable', 'capability', 'The project workspace is unavailable; pass the code inline.');
      const text = await readText(String(path));
      if (!text.length || text.length > max) fail(413, 'code_path_size', 'validation', `The file must hold 1 to ${max} characters${max === 262144 ? ' of code' : ''}.`);
      return { ...rest, [field]: text };
    };
    const programToolSchema = () => {
      const base = modelToolSchema('CreateParameterProgramRequest') as { properties: object; required: string[] };
      return { ...base, properties: { ...base.properties, ...pathSchema, orchestration: orchestrationSchema }, required: readText ? base.required.filter(name => name !== 'template') : base.required };
    };
    const pathNote = readText ? ' Pass path to a project sandbox file you wrote with write/edit instead of pasting its text again; fix a draft with edit and save by path.' : '';
    const directGuidance = ' Delegate generation-scale code to a worker only while you have other independent work to do meanwhile (another deliverable, an independent part, or alternative candidates). When this code is the only work on the critical path, write it here with orchestration mode direct and a short reason: waiting for a worker then only adds handoff and review time.';
    let operationNames: string[] = [];
    let codeLane: CodeCall['lane'] | undefined;
    let composeAction: 'ComponentScaffold' | 'ComponentApply' | undefined;
    let surfaceRevision = 0;
    let surfaceRefreshedInTurn = false;
    let selection: ExecutionToolSelection = { operations: [], codeLanes: [], unobservedNames: [], reason: 'target_required' };
    let surfaceFingerprint = '';
    /**
     * D6: exact schemas of the current selection. They are delivered as aimo_discover result data and enforced in the
     * execution callbacks; the tool definitions themselves stay byte-identical for the session.
     */
    type ExactSurface = { targetRef?: string; codeLanes: CodeCall['lane'][]; execute?: Record<string, unknown>; runCode?: Record<string, unknown>; fingerprint: string };
    let exact: ExactSurface = { codeLanes: [], fingerprint: '' };
    /** Fingerprint of the exact schema last returned by aimo_discover, per targetRef ('' when the surface has none). */
    const discoveredSchemas = new Map<string, string>();
    const allCodeLanes: CodeCall['lane'][] = ['CSharpCode', 'GhCode'];
    const targetRefSchema = { type: 'string', minLength: 1, maxLength: 128 };
    const managedOutputSchema = { type: 'object', properties: { name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\\.(?:gh|3dm)$', maxLength: 84 } }, required: ['name'], additionalProperties: false };
    /** `targetRef`: null = generic (any reference), undefined = the surface has none, string = fixed by the selection. */
    const runCodeSchema = (lanes: CodeCall['lane'][], targetRef: string | null | undefined) => objectSchema({
      lane: { type: 'string', enum: lanes }, name: { type: 'string', minLength: 1, maxLength: 160 }, content: { type: 'string', minLength: 1, maxLength: 262144 }, ...pathSchema,
      program: modelToolSchema('CreateParameterProgramRequest'), inputBindings: { type: 'array', items: modelToolSchema('InputBinding'), maxItems: 128 },
      ...(targetRef === null ? { targetRef: targetRefSchema } : typeof targetRef === 'string' ? { targetRef: { type: 'string', const: targetRef } } : {}), expectedGeneration: { type: 'integer', minimum: 0 }, repairsExecutionId: modelToolSchema('ProtocolId'), description: { type: 'string', maxLength: 4096 }, orchestration: orchestrationSchema, ...(options.callbacks.declare ? { declarations: declarationsSchema } : {}),
    }, ['lane', 'inputBindings', ...(typeof targetRef === 'string' ? ['targetRef'] : [])]);
    /** The exact schema the model was given for the current target; calling without one asks for discovery first. */
    const exactFor = (toolName: 'aimo_execute' | 'aimo_run_code', args: Record<string, unknown>) => {
      const current = exact;
      const schema = toolName === 'aimo_execute' ? current.execute : current.runCode;
      const delivered = discoveredSchemas.get(current.targetRef ?? '');
      // Formerly the tool was absent until discovery, so such a call was an invalid tool call; it still counts as one.
      if (!schema || delivered === undefined) fail(409, 'target_reference_conflict', 'validation', toolName === 'aimo_execute'
        ? 'No execution schema was discovered for the current target. Call aimo_discover with its targetRef and operationNames or codeLane, then use the returned executionSchema.'
        : 'No code lane was discovered for the current target. Call aimo_discover with its targetRef and codeLane, then use the returned executionSchema.');
      const changed = delivered !== current.fingerprint;
      // The exact schema fixes targetRef, so a different reference is reported as a schema difference first.
      const checked = exactExecutionArguments(toolName, schema, args, changed);
      if (current.targetRef !== checked.targetRef) fail(409, 'target_reference_conflict', 'conflict', 'Refresh discovery and use the targetRef declared by the current executionSchema.');
      return { current, args: checked };
    };
    /** What one refresh observed, even when a later refresh has since replaced the session-wide state. */
    type SurfaceSnapshot = { selection: ExecutionToolSelection; exact: ExactSurface };
    let refreshSurface: (refresh?: SurfaceRefresh) => Promise<SurfaceSnapshot | undefined> = async () => undefined;
    /** Discovery mutates the shared focus (operationNames/codeLane/target); concurrent calls run one at a time. */
    let discoveryQueue: Promise<unknown> = Promise.resolve();
    /**
     * D8: catalogs this context already holds. Opening the session starts context epoch 1; a continuation branch
     * starts a new one, and so does every completed compaction (subscribed once the session exists).
     */
    const catalogs = new CatalogDeliveryLedger();
    const references = new TargetReferenceDeliveryLedger();
    const invalidExamples = new InvalidCallExamples();
    if (options.continuation) { catalogs.advance(); references.advance(); }
    /** A discovery result for the model, with catalogs already in this epoch's context replaced by a pointer. */
    const deliverCatalogs = (observed: unknown, fullCatalog: unknown) => {
      const refs = references.elide(summarizeDiscovery(observed));
      const catalog = catalogs.elide(refs.value, fullCatalog === true);
      return { value: catalog.value, commit: () => { catalog.commit(); refs.commit(); } };
    };
    const fullCatalogSchema = { type: 'boolean', description: 'Return the full operation catalog even when this context already holds it unchanged.' };
    // 6.5: after a tool, the surface is refreshed with a concrete reason (action-observation.ts surfaceRefreshAfter).
    // Every execution re-observes its own target before dispatch, so the final generation check never depends on reuse.
    /** 7.2: declarations are applied before the host call; the call is attributed only after, to the leaf they started. */
    const declared = async (callId: string, name: string, args: Record<string, unknown>, targetRef?: string) => {
      const declarations = args.declarations as ExecutionDeclarations | undefined;
      if (!declarations || !options.callbacks.declare) return;
      const { declarations: _declarations, orchestration: _orchestration, targetRef: _targetRef, ...action } = args;
      try { await options.callbacks.declare(callId, declarations, targetRef, { name, ...action }); }
      finally { if (declarations.plan) options.callbacks.activity?.(callId, name); }
    };
    const invoked = new Set<string>();
    // An unpublished tool fault told the model to "inspect service diagnostics" while leaving
    // none (2026-09-14 [70]). Record it and hand back the same traceId, so the sentence names
    // something that exists.
    const toolFault = (error: unknown) => {
      const traceId = id();
      sharedFaultLog.record(error, traceId, { operationId: 'piTool' });
      return { code: 'tool_failed', category: 'execution', message: `Tool failed (service trace ${traceId}); do not assume the host operation did not run.` };
    };
    const failure = (error: unknown) => {
      const detail = error instanceof CloudError ? error.error : error instanceof ExecutionSchemaMismatch
        ? { code: 'execution_schema_mismatch', category: 'validation', message: error.message, issues: error.issues, dispatched: false, changedSinceDiscovery: error.changedSinceDiscovery,
          nextStep: error.changedSinceDiscovery ? 'The executionSchema changed after the last aimo_discover. Call aimo_discover again and use its current executionSchema.'
            : error.toolName === 'aimo_run_code' ? 'Correct the listed fields using the aimo_run_code definition, with a lane from executionSchema.lanes and executionSchema.targetRef from the latest aimo_discover.'
            : 'Correct the listed fields to match executionSchema.aimo_execute from the latest aimo_discover.' }
        : error instanceof ContractValidationError
        ? { code: 'invalid_contract', category: 'validation', message: error.message.slice(0, 512), issues: error.issues.slice(0, 8), nextStep: 'Correct the listed fields using the current tool schema.' }
        : toolFault(error);
      return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: detail, ...(error instanceof CompletionBlockedError ? { blockers: error.blockers } : {}), ...(error instanceof CloudError && 'completionReport' in error ? { ...(error.completionReport as object), ...('blockers' in error ? { blockers: error.blockers } : {}) } : {}) }) }], details: { aimoErrorCode: detail.code, aimoErrorCategory: detail.category } };
    };
    /**
     * Fast parent tier: generation-scale work never runs on the fast model. The call that needs it is refused before any
     * effect, the session switches to the configured strong model and thinking level, and the strong model repeats it.
     */
    const fastModel = options.fastTier ? runtime.getModel(options.fastTier.provider, options.fastTier.model) : undefined;
    let onFastTier = !!fastModel && !!model;
    let escalationSession: { setModel(next: NonNullable<ReturnType<typeof runtime.getModel>>): Promise<void>; setThinkingLevel(level: NonNullable<CreateAgentSessionOptions['thinkingLevel']>): void } | undefined;
    // Fail closed: generation-scale work runs only once the strong model is installed. Every such call of the fast
    // model's escalating turn is refused (parallel calls carry fast-model arguments too); the turn guard clears only when
    // a turn starts on the strong model. A failed switch keeps the fast tier, so the next call tries again and is refused.
    let refuseFastTurn = false;
    // One switch at a time: parallel calls of the same turn wait for the same attempt instead of switching twice.
    let switching: Promise<boolean> | undefined;
    const switchToStrong = async (name: string): Promise<boolean> => {
      try {
        if (!escalationSession) return false;
        await escalationSession.setModel(model!);
        if (this.configuration.thinkingLevel) escalationSession.setThinkingLevel(this.configuration.thinkingLevel);
      } catch { return false; }
      onFastTier = false;
      options.fastTier!.escalated(name);
      return true;
    };
    /**
     * Calls that produce or run generated work: code and program creation, run-code, code/sequence/compose execution,
     * delegation, and the sandbox's write/edit and any bash command that is not a single read-only listing or read.
     */
    const generationScale = (name: string, args: Record<string, unknown>): boolean => {
      if (name === 'aimo_execute') return (args.operationOrCode as { kind?: unknown } | undefined)?.kind !== 'operation';
      if (name === 'bash') return !READ_ONLY_COMMAND.test(String(args.command ?? '')) || /-exec|-ok\b|-delete|-fprint/.test(String(args.command ?? ''));
      return ['aimo_create_code', 'aimo_create_program', 'aimo_create_visual', 'aimo_run_code', 'aimo_delegate', 'aimo_generate_model', 'write', 'edit'].includes(name);
    };
    const escalateFor = async (name: string, args: Record<string, unknown>): Promise<void> => {
      if (!onFastTier && !refuseFastTurn) return;
      if (!generationScale(name, args)) return;
      if (onFastTier) {
        refuseFastTurn = true;
        const attempt = switching ??= switchToStrong(name).finally(() => { switching = undefined; });
        if (!await attempt) fail(503, 'parent_escalation_failed', 'capability', `${name} is generation-scale work and the strong model could not be selected. Nothing was executed.`);
      }
      fail(409, 'parent_escalated', 'capability', `${name} is generation-scale work, so this session now runs on the strong model. Nothing was executed; call ${name} again.`);
    };
    const tool = (name: string, description: string, parameters: Record<string, unknown>, execute: (callId: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>, refreshAfter = true): ToolDefinition => ({ name, label: name, description, parameters: parameters as ToolDefinition['parameters'], execute: async (callId, args, signal) => routeContext.run({parentId:callId,requestId:currentRequestId,trigger:name,observe},async () => {
      invoked.add(callId);
      let failed = true, produced: unknown;
      try {
        await escalateFor(name, args as Record<string, unknown>);
        const stage: TaskStage | undefined = ['aimo_create_code','aimo_create_program','aimo_create_visual'].includes(name) ? 'prepare'
          : name === 'aimo_read_skill' ? 'projection' : ['aimo_visual_review','aimo_complete'].includes(name) ? 'verification' : undefined;
        const output = stage ? await observeTaskStage({ id: id(), parentId: callId, toolCallId: callId, requestId: currentRequestId, stage,
          ...(name === 'aimo_read_skill' && typeof (args as Record<string,unknown>).name === 'string' ? { task: { methodRef: { name: String((args as Record<string,unknown>).name), version: options.bundle.manifest.version } } } : {}) }, observe,
          () => execute(callId, args as Record<string, unknown>, signal), value => {
            if (name !== 'aimo_visual_review' || (args as Record<string,unknown>).action !== 'review') return 'succeeded';
            const state = (value as {state?:string} | undefined)?.state;
            return state === 'passed' ? 'succeeded' : state === 'blocked' ? 'failed' : state === 'revise' || state === 'pending' ? 'partial' : 'unknown';
          }) : await execute(callId, args as Record<string, unknown>, signal);
        failed = false; produced = output;
        if (name === 'aimo_create_code' || name === 'aimo_create_program' || name === 'aimo_create_visual') {
          try {
            const values = name !== 'aimo_create_program' ? [output] : ['programRef','templateRef','codeArtifactRef'].map(key => (output as Record<string,unknown>)[key]);
            const evidenceRefs = values.map(value => assertContract<ArtifactRef>('ArtifactRef', value));
            observe({ kind: 'task_stage', id: id(), parentId: callId, toolCallId: callId, requestId: currentRequestId,
              stage: 'projection', startedAt: now(), durationMs: 0, status: 'succeeded', task: { evidenceRefs } });
          } catch { /* Invalid or unavailable provenance never changes the tool result. */ }
        }
        const content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[] = [{ type: 'text', text: JSON.stringify(output ?? { accepted: true }) }];
        // An inspection's own image belongs in the turn that asked for it. Reading it back in a
        // separate turn costs a whole model round trip for something already produced here.
        if ((name === 'aimo_execute' || name === 'aimo_run_code') && options.callbacks.readArtifact) {
          // One per execution: a read receipt is keyed by tool call, so a second image would
          // overwrite the first one's evidence rather than add to it.
          const produced = (output as { snapshot?: { artifactRefs?: unknown[] } } | undefined)?.snapshot?.artifactRefs ?? [];
          for (const candidate of produced.slice(0, 4)) {
            let ref: ArtifactRef;
            try { ref = assertContract<ArtifactRef>('ArtifactRef', candidate); } catch { continue; }
            try {
              const read = await options.callbacks.readArtifact(ref);
              if (!read.image) continue;
              content.push({ type: 'image', data: read.image.data, mimeType: read.image.mimeType });
              attachedExecutionImage.set(callId, ref);
              break;
            } catch { /* Too large or unavailable: the reference stays in the result and the obligation stays open. */ }
          }
        }
        return { content, details: {} };
      } catch (error) { return failure(error); }
      finally { if (refreshAfter) await refreshSurface(surfaceRefreshAfter(name, args as Record<string, unknown>, failed, produced)); }
    }) });
    const imageReads = new Map<string, ArtifactRef>();
    /** Images delivered inside an execution's own tool result, pending their read receipt. */
    const attachedExecutionImage = new Map<string, ArtifactRef>();
    const customTools = [
      ...(options.callbacks.workingSet ? [
        tool('aimo_working_set', 'Read the confirmed files and roles. Supply a complete proposed working set with its current expectedRevision. A direct user instruction naming the document and current inputs can be accepted automatically; ask no duplicate question first. Otherwise the same run waits for their decision. Never treat inspection as permission. Keep GH parametric delivery unless the user explicitly agrees to another delivery medium. deliveryMode selects an approved modeling medium, not a screenshot/file export format. With unchanged targets and roles, keep auto for requested PNG previews and Rhino parameter programs; no working-set proposal is needed for that output choice.', objectSchema({ change: modelToolSchema('WorkingSetProposalRequest') }, []), (toolId, args, signal) => options.callbacks.workingSet!(args.change === undefined ? undefined : assertContract('WorkingSetProposalRequest', args.change), signal, toolId)),
        // Inspection is projected exactly like discovery. Returning the raw observation shipped
        // every operation's full parameterSchema twice (2026-09-14: 90-112 KB per call against
        // ~18 KB for the same content via aimo_discover), which is the two-level schema design
        // simply not applying on this path.
        tool('aimo_inspect_target', 'Inspect an observed target without changing focus or working-set permissions. Use this before proposing related documents. To execute, select a confirmed working-set target with aimo_discover.', objectSchema({ targetRef: { type: 'string', minLength: 1, maxLength: 128 }, fullCatalog: fullCatalogSchema }, ['targetRef']), async (_id, args, signal) => {
          const { value, commit } = deliverCatalogs(await options.callbacks.discover(args.targetRef as string, true), args.fullCatalog);
          JSON.stringify(value); if (!signal?.aborted) commit(); return value;
        }, false),
      ] : []),
      tool('aimo_discover', 'First inspect operation summaries, then select operationNames for this task. Use codeLane for user-requested C# or an appropriate code fallback; GhCode is GH C#, not Python. Select a composeAction only for a component workflow. In auto mode operationNames and codeLane can form one bounded task bundle, retained across calls on the same target. Composer remains a separate focus. Supply an observed targetRef to choose the target for this lookup and future calls; omit it to list all authorized targets. When a selection is ready the result carries executionSchema: the exact aimo_execute argument schema for that targetRef plus its code lanes for aimo_run_code. Execution calls are validated against it and refused on any difference. The summaries and executionSchema already carry every operation\'s parameter schema: never execute describe_capabilities or read the catalog artifact to learn them. An aimo.preflight message already holds what AiMo observed at the start of the run (devices, target references with Ready documents, working set, open visual obligations; the plan is aimo.plan): do not repeat those reads at the start, call this with a targetRef to select a target and receive its executionSchema, or again after the state changes. If the request needs a Rhino or Grasshopper document and none is Ready there, tell the user what to open and call aimo_complete with that blocker in the same turn instead of polling.', objectSchema({ targetRef: { type: 'string', minLength: 1, maxLength: 128 }, operationNames: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 128 }, maxItems: 16, uniqueItems: true }, codeLane: { type: 'string', enum: ['CSharpCode', 'GhCode'] }, composeAction: { type: 'string', enum: ['ComponentScaffold', 'ComponentApply'] }, fullCatalog: fullCatalogSchema }, []), (_id, args, signal) => { const run = discoveryQueue.then(async () => {
        if (args.composeAction !== undefined && (args.operationNames !== undefined || args.codeLane !== undefined)) fail(400, 'tool_focus_conflict', 'validation', 'Select a Composer action separately from the operation/code bundle.');
        if (args.operationNames !== undefined) { operationNames = [...args.operationNames as string[]].sort(); composeAction = undefined; }
        if (args.codeLane !== undefined) { codeLane = args.codeLane as CodeCall['lane']; composeAction = undefined; }
        if (args.composeAction !== undefined) { composeAction = args.composeAction as typeof composeAction; operationNames = []; codeLane = undefined; }
        let observed: unknown; let snapshot: SurfaceSnapshot | undefined; let delivered: (() => void) | undefined;
        try { ({ value: observed, commit: delivered } = deliverCatalogs(await options.callbacks.discover(args.targetRef as string | undefined), args.fullCatalog)); }
        finally { snapshot = await refreshSurface(observed === undefined ? { reason: 'after:aimo_discover:error', reusable: false } : { reason: 'after:aimo_discover', reusable: true }); }
        // The result describes this discovery's own observation, never a concurrent refresh's.
        const { selection: selected, exact: current } = snapshot ?? { selection, exact };
        let executionSchema: Record<string, unknown> | undefined;
        if (current.execute) {
          discoveredSchemas.set(current.targetRef ?? '', current.fingerprint);
          const { declarations: _declarations, ...properties } = current.execute.properties as Record<string, unknown>;
          executionSchema = { targetRef: current.targetRef ?? null, lanes: current.codeLanes, aimo_execute: compactExecutionSchema({ ...current.execute, properties }) };
        }
        const example = current.execute ? invalidExamples.example(current.execute, current.fingerprint, catalogs.epoch) : undefined;
        const result = { discovery: observed, ...(example ? { example } : {}), ...(executionSchema ? { executionSchema } : {}), executionSelection: { reason: selected.reason, ...(selected.blockedOperationNames ? { blockedOperationNames: selected.blockedOperationNames, nextStep: selected.nextStep } : {}), ...(selected.requiredScope ? { requiredScope: selected.requiredScope, candidateTargets: selected.candidateTargets, nextStep: selected.nextStep } : {}), ...(selected.codeLaneRequiredScope ? { codeLaneRequiredScope: selected.codeLaneRequiredScope, candidateTargets: selected.candidateTargets, nextStep: selected.nextStep } : {}), ...(selected.reason === 'selection_too_large' ? { nextStep: 'Select fewer operationNames so their full parameter schemas fit the model tool budget.' } : {}), operations: selected.operations.map(({ name, version, source, scope }) => ({ name, version, source, scope })), codeLanes: selected.codeLanes, unobservedNames: selected.unobservedNames,
          ...(selected.scopeMismatchNames ? { scopeMismatchNames: selected.scopeMismatchNames } : {}), ...(selected.suggestions ? { suggestions: selected.suggestions } : {}) } };
        JSON.stringify(result); if (!signal?.aborted) delivered?.();
        return result;
      }); discoveryQueue = run.catch(() => undefined); return run; }, false),
      tool('aimo_read_skill', 'Read a skill or one of its named method resources from the immutable AiMo publication. Reading guidance never enables new tools.', objectSchema({ name: string, resource: string }, ['name']), async (_id, args) => {
        const skill = skillRegistry.find(item => item.name === args.name);
        const surface = skill?.requires ? await options.callbacks.toolSurface?.() : undefined;
        const result = await readRegisteredSkill(skillRegistry, options.workspace, String(args.name), args.resource as string | undefined,
          skillCatalogForTarget(surface?.target, surface?.discovery?.capabilities));
        if (result.code === 'skill_not_allowed') fail(403, result.code, 'auth', 'Skill is not in this run publication.');
        if (result.code) return result;
        // Resource reads retain the owning skill's hash-bound rules; project skills retain only a read pointer.
        rememberSkill({ name: result.name, contentHash: skill?.contentHash ?? result.contentHash!, ...(skill?.digest ? { digest: skill.digest } : {}) });
        return { ...result, bundle: bundleRef(options.bundle) };
      }, false),
      ...(options.callbacks.visualReview ? [tool('aimo_visual_review', 'Declare visual criteria before modeling. In a modeling task, custom C# is conservatively treated as a possible visual write, including inspection scripts: declare criteria before the first C# call or use observed read-only operations. After reading reference and preview images record pass/revise/blocked. Pass requires visible=true, framed=true and differences=[]; accepted intentional adaptations belong in observation, unresolved material differences require revise/blocked. Empty or cropped images cannot pass. A revise decision needs a concrete nextAction, followed by an adjustment and a new preview. Use action=list after recovery.', modelToolSchema('VisualReviewRequest'), (_id, args) => options.callbacks.visualReview!(assertContract<import('@aimo/contracts').VisualReviewRequest>('VisualReviewRequest', args)), false)] : []),
      { name: 'aimo_read_artifact', label: 'Read managed artifact', description: 'Inspect an authorized task artifact. Images are returned as image content; text/code/JSON as text. Native formats return metadata and download references without loading binary contents. Optional scene combines bounded authorized JSON references by exact layers/IDs. Optional slices batches up to eight independent pointers in one bounded result. Optional slice selects an exact JSON pointer (empty for root/text), offset and limit; follow returned nested pointers or nextOffset without rerunning host code. Choose scene or slice, not both; missing coverage stays explicit. When several artifacts are already known to be needed, read them in one round rather than one call per turn.', parameters: objectSchema({ artifactRef: reference, scene:sceneEvidenceSchema, ...artifactReadSelectionSchema }, ['artifactRef']) as ToolDefinition['parameters'], execute: async (_toolCallId, args) => {
        invoked.add(_toolCallId);
        try {
          if (!options.callbacks.readArtifact) fail(503, 'artifact_reader_unavailable', 'capability', 'Managed artifact reader is unavailable.');
          const ref = assertContract<ArtifactRef>('ArtifactRef', (args as Record<string, unknown>).artifactRef);
          const result = await observeTaskStage({ id: id(), parentId: _toolCallId, toolCallId: _toolCallId, requestId: currentRequestId,
            stage: 'projection', task: { evidenceRefs: [ref] } }, observe,
            () => options.callbacks.readArtifact!(ref, (args as Record<string,unknown>).scene as SceneEvidenceRequest|undefined, (args as Record<string,unknown>).slice as ArtifactSliceRequest|undefined, (args as Record<string,unknown>).slices as ArtifactSliceRequest[]|undefined));
          if (result.image) imageReads.set(_toolCallId, assertContract<ArtifactRef>('ArtifactRef', (args as Record<string, unknown>).artifactRef));
          return { content: result.image ? [{ type: 'image' as const, data: result.image.data, mimeType: result.image.mimeType }] : [{ type: 'text' as const, text: result.text ?? result.notice ?? 'No readable content.' }], details: {} };
        } catch (error) { return failure(error); }
      } } satisfies ToolDefinition,
      tool('aimo_request_input', 'Ask the user only for missing design information or a genuinely ambiguous target choice. Use existing observations and authorization first. Never ask the user to fix internal task/verification states or confirm that an unknown execution finished; use aimo_reconcile. The same run waits without executing host work, except in a run the person started in YOLO mode: there choice and text questions do not wait (a choice continues with its defaultOptionId, or the first option), the result says deferred with the assumptions to state in your reply, and a later answer arrives as an aimo.input-answer message; target questions always wait. Give each design choice a defaultOptionId naming the option you would assume. A text answer may carry contextLabel (the card the person answered from) and mark: a sketch image drawn over sourceArtifactRef with an optional normalized region; read mark.artifactRef with aimo_read_artifact before acting on it.', objectSchema({ questions: { type: 'array', minItems: 1, maxItems: 16, items: modelToolSchema('InputQuestion') } }), (toolCallId, args, signal) => options.callbacks.requestInput((args.questions as unknown[]).map(v => assertContract<InputQuestion>('InputQuestion', v)), signal, toolCallId)),
      tool('aimo_create_code', 'Save immutable code; never run it on the cloud filesystem.' + directGuidance + ' Include orchestration with a concise task-specific direct/fallback reason, or accepted worker IDs for integration; an unexplained direct generation is recorded as such. No extra user confirmation.' + pathNote, objectSchema({ name: string, content: string, ...pathSchema, orchestration:orchestrationSchema },readText ? ['name'] : ['name','content']), async (_id, raw) => {const args = await fromPath(raw, 'content');codeDecision(_id,'aimo_create_code',args);return options.callbacks.createCode(String(args.name), String(args.content));}, false),
      ...(options.callbacks.createVisual ? [tool('aimo_create_visual', 'Save a visual explanation as an immutable artifact: format mermaid (flowcharts, sequences, state or timeline diagrams), svg (drawings, diagrams, annotated sketches; one <svg> root, no scripts or external resources), anchor (a validated aimo/anchor-entity/v1 JSON entity with exact evidence and projection references), or html (a static page for tables and small reports; scripts and network loads never run). Up to 524288 characters. Returns artifactRef; include it in aimo_complete artifactRefs to deliver it to the canvas.' + (readText ? ' Pass path to a project sandbox file instead of pasting its text again.' : ''), objectSchema({ name: { type: 'string', minLength: 1, maxLength: 200 }, format: { type: 'string', enum: ['mermaid', 'svg', 'html', 'anchor'] }, content: { type: 'string', minLength: 1, maxLength: 524288, description: 'For anchor, every object rejects unknown fields. Required JSON keys: schemaVersion="aimo/anchor-entity/v1", anchorId, title, kind, target, constraint, state, projection, assetRefs, shared=[], parentAnchorRef, authors. target: metric {type:"artifact.scalar",artifactRef,jsonPointer,valueType:"number"|"boolean"|"string",unit} or {type:"rhino.objectCount",query}; selection {type:"rhino.objects",query}; region {type:"world.aabb",min:[x,y,z],max:[x,y,z],unit,match:"intersects"|"contains"}; view {type:"rhino.openViewport",viewportName}. query supports ids/names/objectTypes/layers arrays, userStrings string map, visible/selected booleans; at least one predicate. constraint=null or {operator:"eq"|"ne"|"lt"|"lte"|"gt"|"gte"|"between",value,unit,sourceRefs:[1-16 sources]}. Sources: {kind:"artifact",artifactRef:{artifactId,version},locator?} or {kind:"resource",resourceRef:{resourceId,contentVersion},locator?}. assetRefs=[{ref:source,purpose:"input"|"requirement"|"recipe"|"output"|"context"}]. Unverified state: {status:"unverified",value:null,unit:null,observedAt:null,sourceRunId:null,sourceExecutionId:null,documentVersion:null,resolvedCount:null,truncated:false,confidence:null,evidenceRefs:[],error:null}. Observed state requires observedAt ISO timestamp, sourceRunId and evidenceRefs; failed requires observedAt and error:{code,message}, with value=null. projection and parentAnchorRef are exact {artifactId,version} or null. authors must contain 1-16 {kind:"agent",runId,toolCallId,at} or {kind:"human",principalId,at}; they are overwritten by the server, so valid placeholder authors are permitted.' }, ...pathSchema }, readText ? ['name', 'format'] : ['name', 'format', 'content']), async (toolCallId, raw) => { const args = await fromPath(raw, 'content', 524288); const runId = activeVisualRunId; if (!runId) fail(409, 'anchor_run_required', 'validation', '锚点创建需要当前运行'); if (briefDraft) {
          if (args.format !== 'anchor') fail(400, 'brief_anchor_draft_required', 'validation', 'Brief drafting only publishes anchors.');
          const anchor = parseJson(String(args.content)) as { anchorId?: string; state?: { status?: string; value?: unknown; observedAt?: unknown; evidenceRefs?: unknown[] } };
          if (!anchor.anchorId?.startsWith('brief:') || anchor.state?.status !== 'unverified' || anchor.state.value !== null || anchor.state.observedAt !== null || anchor.state.evidenceRefs?.length !== 0) fail(400, 'brief_anchor_draft_required', 'validation', 'Brief anchors must be unverified AI drafts without observations.');
        }
        return options.callbacks.createVisual!(String(args.name), args.format as 'svg' | 'html' | 'mermaid' | 'anchor', String(args.content), { kind: 'agent', runId, toolCallId, at: now() }); }, false)] : []),
      ...(options.callbacks.createProgram ? [tool('aimo_create_program', 'Publish reusable C#/GH parameter code for the canvas. Declare scalar parameters with labels/defaults/units/bounds. Use {{aimo:name}} as a standalone C# expression OUTSIDE strings/comments in template. Returns programRef, templateRef and materialized codeArtifactRef; execute only the materialized codeArtifactRef via aimo_execute. Never guess or replace arbitrary literals. Canvas users can save values and explicitly rerun this program. Publishing a program is generation-scale work.' + directGuidance + ' Include orchestration with a task-specific direct/fallback reason, or accepted worker IDs for integration. To publish an accepted worker candidate saved from a sandbox file, edit that file to insert the {{aimo:name}} expressions and publish it by path instead of retyping it.' + pathNote, programToolSchema(), async (_id, raw) => {const args = await fromPath(raw, 'template');codeDecision(_id,'aimo_create_program',args);const {orchestration,...request}=args;return options.callbacks.createProgram!(request);}, false)] : []),
      ...(options.callbacks.generateModel ? [tool('aimo_generate_model', 'Generate a 3D reference model with Tripo3D from a text prompt or one PNG/JPEG/WebP image (not both), and wait for it (usually 1–3 minutes). Each new generation is a PAID provider task (about 10 credits for text, 20 for an image). When the request did not itself ask for a generated model, the tool asks the person to confirm the cost and waits for the answer; a declined confirmation is final for that call. At most 2 generations per run. faceTier: 40000 massing, 150000 components (default), 300000 fine detail. To read or wait on a generation already started, pass only its jobId: that never starts or charges anything. The result is reference geometry, not the deliverable: read meshRef with aimo_model_read (summary, samples, plane sections) and rebuild the design as editable Rhino geometry; the GLB (glbRef) is for the person to view.', objectSchema({ prompt: { type: 'string', minLength: 1, maxLength: 1024 }, imageRef: reference, faceTier: { type: 'integer', enum: [40000, 150000, 300000] }, jobId: { type: 'string', minLength: 1, maxLength: 128 } }, []), (callId, args, signal) => options.callbacks.generateModel!(callId, args as { prompt?: string; imageRef?: ArtifactRef; faceTier?: number; jobId?: string }, signal), false),
        tool('aimo_model_read', 'Read a bounded view of the neutral mesh (meshRef) of a generated model: summary (bounds, triangle count), up to 128 surface samples, or a plane section at an axis offset in metres. GLBs are not readable here; binary content is never returned.', objectSchema({ artifactRef: reference, view: { type: 'string', enum: ['summary', 'samples', 'section'] }, count: { type: 'integer', minimum: 1, maximum: 128 }, axis: { type: 'string', enum: ['x', 'y', 'z'] }, offset: { type: 'number' } }, ['artifactRef', 'view']), (_id, args) => options.callbacks.readModel!(args as { artifactRef: ArtifactRef; view: 'summary' | 'samples' | 'section'; count?: number; axis?: 'x' | 'y' | 'z'; offset?: number }), false)] : []),
      ...(options.callbacks.annotate ? [tool('aimo_annotate', 'Annotate an exact artifact version from this run\'s delivered results or frozen inputs. Save circles, boxes or arrows with short explanatory labels through the same board annotation path as the person. Each call has 1-8 marks and normalized coordinates. Annotations are notes, never decisions. Newly generated intermediate artifacts must first be delivered by aimo_complete. pageId defaults to page-1.', objectSchema({ artifactRef: reference, pageId: { type: 'string', minLength: 1, maxLength: 128 }, marks: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['kind', 'label'], properties: { kind: { type: 'string', enum: ['circle', 'box', 'arrow'] }, label: { type: 'string', minLength: 1, maxLength: 40 }, box: { type: 'object', additionalProperties: false, required: ['x', 'y', 'w', 'h'], properties: Object.fromEntries(['x', 'y', 'w', 'h'].map(key => [key, { type: 'number', minimum: 0, maximum: 1 }])) }, points: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number', minimum: 0, maximum: 1 } } } } } } }, ['artifactRef', 'marks']), async (callId, args) => options.callbacks.annotate!(callId, args as unknown as AnnotateRequest), false)] : []),
      ...(options.callbacks.confirmAnchor ? [tool('aimo_confirm_anchor', 'Confirm an exact authorized anchor without changing its target, constraint or observation. In ask mode this records an AI suggestion for the person\'s existing Confirm action; in yolo mode it publishes a confirmed revision with agent authorship. Include an applied result artifactRef in the final delivery.', objectSchema({ artifactRef: reference }), async (callId, args) => options.callbacks.confirmAnchor!(callId, assertContract<ArtifactRef>('ArtifactRef', args.artifactRef)), false)] : []),
      ...(options.callbacks.decide ? [tool('aimo_decide', 'Use action=list to inspect open decisions, or action=answer (default) with actionId, expectedRevision and answers. runId defaults to the current run. Only this initiator\'s project decisions are accessible. Answers use the same path as the person: ask records a suggestion without applying it; yolo applies it with agent authorship. A person can override an AI answer.', objectSchema({ action: { type: 'string', enum: ['list', 'answer'] }, runId: { type: 'string', minLength: 1, maxLength: 128 }, actionId: { type: 'string', minLength: 1, maxLength: 128 }, expectedRevision: { type: 'integer', minimum: 0 }, answers: { type: 'array', minItems: 1, maxItems: 16, items: modelToolSchema('InputAnswer') } }, []), async (callId, args) => options.callbacks.decide!(callId, args as unknown as AgentDecisionRequest))] : []),
      ...(options.callbacks.delivery ? [tool('aimo_declare_delivery', 'Declare the result kind and expected number at the beginning of this run so the canvas can reserve slots. Text means an explicit text request; cards means design results with incidental notes. This does not complete the run.', objectSchema({ deliverable: { type: 'string', enum: ['text', 'cards'] }, expected: { type: 'integer', minimum: 1, maximum: 128 } }, []), async (_id, args) => {
        deliveryDeclaration = { ...deliveryDeclaration, ...args };
        options.callbacks.delivery!(deliveryDeclaration);
        return { accepted: true, ...deliveryDeclaration };
      })] : []),
      tool('aimo_complete', 'For an explicit text request include the full requested text in summary and declare deliverable=text; otherwise declare cards. Supply expected (1-128) when known. These declarations are encoded as leading deliverable: and expected: summary lines; the protocol remains unchanged. Verify all plan, visual, delivery, quality, worker and execution evidence. artifactRefs selects final user deliverables only. Use disposition=blocked only for an external prerequisite verified by fresh complete discovery or a classified provider failure. Capability absence uses code operation_missing:<name>@<version> for the selected target. A blocked report does not complete unfinished work. On an unmet report repair the listed conditions; use cursor=nextCursor to read the rest of the same evidence snapshot.', objectSchema({ summary: string, deliverable: { type: 'string', enum: ['text', 'cards'] }, expected: { type: 'integer', minimum: 1, maximum: 128 }, artifactRefs: { type: 'array', items: reference, maxItems: 128 }, disposition: { type: 'string', enum: ['complete', 'blocked'] }, blockers: { type: 'array', minItems: 1, maxItems: 8, items: modelToolSchema('CompletionBlocker') }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, ['summary', 'artifactRefs']), async (_id, args) => {
        const declaration = { ...deliveryDeclaration, ...parseDeliverySummary(String(args.summary)).declaration, ...(args.deliverable !== undefined ? { deliverable: args.deliverable as 'text' | 'cards' } : {}), ...(args.expected !== undefined ? { expected: args.expected as number } : {}) };
        const summary = deliverySummary(String(args.summary), declaration);
        if (declaration.deliverable === 'text' && !parseDeliverySummary(summary).text.trim()) fail(400, 'text_delivery_required', 'validation', 'A text deliverable requires the full requested text in summary.');
        const request = assertContract<import('@aimo/contracts').CompletionRequest>('CompletionRequest', { summary, artifactRefs: args.artifactRefs, ...(args.disposition ? { disposition: args.disposition } : {}), ...(args.blockers ? { blockers: args.blockers } : {}) });
        return await options.callbacks.complete(request.summary, request.artifactRefs, request) ?? { verified: true };
      }, false),
      ...(options.callbacks.readHistory ? [tool('aimo_read_history', 'Read earlier messages of this conversation: messageIds (for example those listed in a continuation projection) returns their bounded text; runId with cursor pages that run\'s message index (ids, roles, short previews). The original transcript is retained; access is re-checked on every read and later requests, and this never grants execution or artifact authority.', objectSchema({ messageIds: { type: 'array', minItems: 1, maxItems: 8, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } }, runId: { type: 'string', minLength: 1, maxLength: 128 }, cursor: { type: 'integer', minimum: 0 } }, []), async (toolCallId, args) => options.callbacks.readHistory!(toolCallId, args as { messageIds?: string[]; runId?: string; cursor?: number }), false)] : []),
      ...(options.callbacks.reconcile ? [tool('aimo_reconcile', 'Query an existing execution from this authorized conversation, including a prior run and retry delivery of its original results. Never reruns the host operation. Use the blocker executionId returned by a tool; if still incomplete, report that fact instead of claiming completion.', objectSchema({ executionId: modelToolSchema('ProtocolId') }), (_id, args, signal) => options.callbacks.reconcile!(String(args.executionId), signal), false)] : []),
    ];
    if (options.callbacks.todo) customTools.push({ name: 'todo', label: '任务计划', description: todoGuidance, parameters: todoSchema as ToolDefinition['parameters'], execute: async (callId: string, args: Record<string, unknown>) => {
      invoked.add(callId);
      options.callbacks.syncHistory();
      const result = await options.callbacks.todo!(callId, args);
      if (result.isError) return { ...result, details: { ...result.details, aimoErrorCode: 'todo_rejected' } };
      return result;
    } });
    if (options.callbacks.workerTools) customTools.push(...(await options.callbacks.workerTools(runtime)).map(worker=>({...worker,execute:async(...args:Parameters<ToolDefinition['execute']>)=>{invoked.add(args[0]);try{await escalateFor(worker.name,args[1] as Record<string,unknown>);}catch(error){return failure(error);}return routeContext.run({parentId:args[0],requestId:currentRequestId,trigger:worker.name,observe},()=>worker.execute(...args));}})));
    // Pi's own read/write/edit/bash, executing only in the project sandbox; they replace the SDK's local built-ins of the same names.
    if (options.workspace) customTools.push(...options.workspace.tools.map(builtin => ({ ...builtin, execute: async (...args: Parameters<ToolDefinition['execute']>) => {
      invoked.add(args[0]);
      try { await escalateFor(builtin.name, args[1] as Record<string, unknown>); } catch (error) { return failure(error) as Awaited<ReturnType<ToolDefinition['execute']>>; }
      return builtin.execute(...args);
    } })));
    const baseToolNames = customTools.map(tool => tool.name);
    // D6: registered once with fixed generic schemas; the exact discovered schema is enforced in the callback.
    customTools.push(tool('aimo_execute', 'Execute on the targetRef of the executionSchema returned by the latest aimo_discover; arguments must match that exact schema (operation name, exact version and parameters, or code lane) and are refused before dispatch otherwise. Focus changes never redirect this call. Use repairsExecutionId when correcting a known pre-execution failure. Document save-as is a separate operation with parameters.Path=aimo-managed-output and managedOutput.name ending .3dm for Rhino or .gh for GH; the Connector allocates a new path. operationOrCode.kind must be "operation", "code", "sequence" or "compose" as declared; never use type names such as CodeCall. For an operation supply name, exact version and parameters; for code supply lane and codeArtifactRef. inputBindings is required (use [] when empty). Use aimo_discover only for capabilities missing from the current task bundle or changed observations. Identity, authorization and deadline are supplied by AiMo. An image this execution produces is returned with its result; reading it again is a wasted round trip.', objectSchema({
      targetRef: targetRefSchema, operationOrCode: { type: 'object', description: 'One call matching executionSchema.aimo_execute.properties.operationOrCode.' }, inputBindings: { type: 'array', items: modelToolSchema('InputBinding'), maxItems: 128 },
      deviceFileBindings: { type: 'array', items: modelToolSchema('DeviceFileBinding'), maxItems: 8 },
      repairsExecutionId: { type: 'string', minLength: 1, maxLength: 128 }, managedOutput: managedOutputSchema, ...(options.callbacks.declare ? { declarations: declarationsSchema } : {}),
    }, ['operationOrCode', 'inputBindings']), async (callId, raw, signal) => {
      options.callbacks.assertTargetAuthorized?.(callId);
      const { current, args } = exactFor('aimo_execute', raw);
      await declared(callId, 'aimo_execute', args, current.targetRef);
      return options.callbacks.execute(callId, assertContract<OperationOrCode>('OperationOrCode', args.operationOrCode), (args.inputBindings as unknown[]).map(value => assertContract<InputBinding>('InputBinding', value)), signal, current.targetRef, args.repairsExecutionId as string | undefined, args.managedOutput as import('@aimo/contracts').ManagedOutput | undefined, true, ((args.deviceFileBindings as unknown[] | undefined) ?? []).map(value => assertContract<DeviceFileBinding>('DeviceFileBinding', value)));
    }));
    if (options.callbacks.runCode) customTools.push(tool('aimo_run_code', 'Persist a bounded immutable code candidate or parameter program and execute it in one call, returning candidate refs and the normal execution result. Use a lane and targetRef listed in the executionSchema from the latest aimo_discover; other lanes or targets are refused before dispatch. Existing worker candidates use aimo_execute instead. Same call identity recovers the original candidate and execution; unknown host effects require aimo_reconcile. ' + directGuidance + ' Provide a task-specific orchestration reason.' + pathNote, runCodeSchema(allCodeLanes, null), async (callId, raw, signal) => {
      options.callbacks.assertTargetAuthorized?.(callId);
      const { current, args: exactArgs } = exactFor('aimo_run_code', raw);
      const args = exactArgs.path === undefined ? exactArgs : await fromPath(exactArgs, 'content');
      if (!current.codeLanes.includes(args.lane as CodeCall['lane'])) fail(409, 'code_lane_unavailable', 'capability', 'The selected code lane is unavailable.');
      codeDecision(callId, 'aimo_run_code', args);
      await declared(callId, 'aimo_run_code', args, current.targetRef);
      const { orchestration: _orchestration, declarations: _declarations, ...request } = args;
      return options.callbacks.runCode!(callId, request as unknown as CodeRunRequest, signal);
    }));
    refreshSurface = async (refresh?: SurfaceRefresh) => {
      const startedAt=now(),started=performance.now(),context=routeContext.getStore(),spanId=id();
      return routeContext.run({parentId:spanId,requestId:context?.requestId??currentRequestId,trigger:'surface:'+(context?.trigger??'initial-or-recovery'),observe},async()=>{
      const revision = ++surfaceRevision;
      let next: ExecutionToolSelection;
      let targetRef: string | undefined;
      let reused: ExecutionToolSurface['reusedObservation'], refreshed: ExecutionToolSurface['refreshedObservation'];
      try { const surface = await options.callbacks.toolSurface?.(refresh) ?? { target: null, preference: 'auto' }; targetRef = surface.targetRef; reused = surface.reusedObservation; refreshed = surface.refreshedObservation; next = executionToolSelection(surface, operationNames, { codeLane, composeAction }); }
      catch { next = { operations: [], codeLanes: [], unobservedNames: [...operationNames], reason: 'capabilities_unknown' }; }
      observe({kind:'route',id:spanId,parentId:context?.parentId,requestId:context?.requestId??currentRequestId,phase:'surface',trigger:context?.trigger??'model-surface',startedAt,durationMs:performance.now()-started,targetKey:targetRef,status:next.reason,
        ...(reused?{reuse:'surface' as const,reason:reused.reason,ageMs:reused.ageMs}:{reason:(refresh?.reason ?? 'initial-or-recovery')+(refreshed?':'+refreshed.reason:'')})});
      if (!registry) return;
      const latest = revision === surfaceRevision;
      if (latest) { surfaceRefreshedInTurn = true; selection = next; }
      const fingerprint = canonicalJson({ parameters: next.parameters ?? null, reason: next.reason });
      if (fingerprint === surfaceFingerprint) return { selection: next, exact };
      const runnableCode = !!next.parameters && next.codeLanes.length > 0 && !!options.callbacks.runCode;
      // Tool definitions are never re-registered here: Pi serializes earlier deferred-tool history against the
      // current registry, so a new schema would rewrite already-sent input items (INCIDENT 70ae6b21).
      const built: ExactSurface = next.parameters ? { targetRef, codeLanes: next.codeLanes, fingerprint: digest([fingerprint, targetRef ?? null, next.codeLanes]),
        execute: options.callbacks.declare ? { ...next.parameters, properties: { ...(next.parameters.properties as Record<string, unknown>), declarations: declarationsSchema } } : next.parameters,
        ...(runnableCode ? { runCode: runCodeSchema(next.codeLanes, targetRef) } : {}) } : { codeLanes: [], fingerprint };
      // Only the latest refresh replaces the session-wide state; a superseded one still reports what it saw.
      if (latest) { surfaceFingerprint = fingerprint; exact = built; }
      return { selection: next, exact: built };
      });
    };
    const planContent = () => 'Current persisted task state for this run (latest snapshot supersedes earlier plan snapshots): ' + canonicalJson(options.callbacks.todoState!());
    let lastPlanContent: string | undefined;
    /** Set at a turn end inside the tool loop; the snapshot is placed by the pre-request drain, like notices. */
    let planChanged = false;
    const persistPlan = async () => {
      if (!options.callbacks.todoState) return;
      const content = planContent();
      if (content === lastPlanContent) return;
      await session.sendCustomMessage({ customType: 'aimo.plan', content, display: false }, { triggerTurn: false });
      lastPlanContent = content;
    };
    let learningQuery: string | undefined;
    /**
     * D6: recalled experience is frozen once sent. Each recall stays at the message it followed until compaction
     * removes that message or an explicit reset boundary (revocation) clears it; a changed recall is appended, and a
     * failed lookup changes nothing. Nothing recalled is persisted.
     */
    const recalls: { anchor?: string; content: string; timestamp: number }[] = [];
    /** First decision per historical aimo_memory result; a later refusal of an allowed result is a revocation. */
    const memoryDecisions = new Map<string, boolean>();
    /** First decision per aimo_read_history result, like memoryDecisions. */
    const historyDecisions = new Map<string, boolean>();
    /** Set once the session exists: appends pending continuation updates at a turn boundary. */
    let appendContinuationUpdate: (inLoop?: boolean) => Promise<void> = async () => undefined;
    const fixedExecutionTools = new Set(['aimo_execute', 'aimo_run_code']);
    const messageKey = (message: unknown) => bytesHash(Buffer.from(JSON.stringify(message)));
    /** Revocation is an explicit, recorded boundary: the one place where already-sent context may change. */
    const resetRecall = (reason: string) => { recalls.length = 0; manager.appendCustomEntry('aimo.context_reset', { reason, at: now() }); };
    /**
     * Durable notice outbox, drained immediately before every model request (first prompt, continuations, resumed
     * prompts): each undelivered item is appended to the transcript after the request's last message, acknowledged from
     * that durable entry, and kept at that exact place in every later request. An item is sent once and never rewritten.
     */
    const deliveredNotices = new Set<string>();
    const acknowledgedAnswers = new Set<string>();
    const deliveredTypes = new Set(['aimo.execution-notice', 'aimo.user-action', 'aimo.input-answer']);
    for (const entry of manager.getBranch()) if (entry.type === 'custom_message' && deliveredTypes.has(entry.customType)) {
      try { const key = JSON.parse(typeof entry.content === 'string' ? entry.content : '').id; if (typeof key === 'string') deliveredNotices.add(key); } catch { /* Invalid historical content names no delivery. */ }
    }
    const placedNotices: { anchor?: string; id: string; message: { role: 'custom'; customType: string; content: string; display: false; timestamp: number } }[] = [];
    const noticeId = (m: { role: string; customType?: string; content?: unknown }) => {
      if (m.role !== 'custom' || typeof m.content !== 'string') return undefined;
      if (m.customType === 'aimo.plan') return 'plan:' + messageKey(m.content);
      if (!m.customType || !deliveredTypes.has(m.customType)) return undefined;
      try { return JSON.parse(m.content).id as string | undefined; } catch { return undefined; }
    };
    const drainNotices = <M extends { role: string }>(messages: M[]): M[] => {
      const pending = options.callbacks.noticeInbox?.() ?? [];
      // Only deferred answers need crash-window acknowledgement repair. Execution notice inboxes may retain
      // delivered entries; re-acknowledging those on every request changes the existing notice callback semantics.
      const reconciled = pending.filter(item => item.customType === 'aimo.input-answer' && deliveredNotices.has(item.id) && !acknowledgedAnswers.has(item.id)).map(item => item.id);
      if (reconciled.length) {
        options.callbacks.noticeDelivered?.(reconciled);
        for (const key of reconciled) acknowledgedAnswers.add(key);
      }
      const fresh: { id: string; customType: string; content: string }[] = pending.filter(item => !deliveredNotices.has(item.id));
      // A plan snapshot sent from turn_end would miss the running loop and later be rebuilt ahead of newer input.
      if (planChanged && options.callbacks.todoState) {
        planChanged = false;
        const content = planContent();
        if (content !== lastPlanContent) { lastPlanContent = content; fresh.push({ id: 'plan:' + messageKey(content), customType: 'aimo.plan', content }); }
      }
      if (fresh.length) {
        const anchor = messages.length ? messageKey(messages.at(-1)) : undefined;
        for (const item of fresh) {
          const entryId = manager.appendCustomMessageEntry(item.customType, item.content, false);
          placedNotices.push({ anchor, id: item.id, message: { role: 'custom', customType: item.customType, content: item.content, display: false, timestamp: Date.parse(manager.getEntry(entryId)!.timestamp) } });
        }
        syncPiTranscript(manager);
        for (const item of fresh) deliveredNotices.add(item.id);
        options.callbacks.noticeDelivered?.(fresh.filter(item => item.customType !== 'aimo.plan').map(item => item.id));
        // Mark only after the callback succeeds, so a failed acknowledgement remains recoverable.
        for (const item of fresh) if (item.customType === 'aimo.input-answer') acknowledgedAnswers.add(item.id);
      }
      if (!placedNotices.length) return messages;
      const present = new Set(messages.map(m => noticeId(m as never)).filter(Boolean));
      const keys = messages.map(messageKey);
      // An anchor that left the context (compaction) takes its notices with it; the transcript keeps them.
      for (let i = placedNotices.length - 1; i >= 0; i--) if (present.has(placedNotices[i]!.id) || placedNotices[i]!.anchor !== undefined && !keys.includes(placedNotices[i]!.anchor!)) placedNotices.splice(i, 1);
      const placed: M[] = placedNotices.filter(n => n.anchor === undefined).map(n => n.message as unknown as M);
      messages.forEach((message, index) => { placed.push(message); for (const n of placedNotices) if (n.anchor !== undefined && keys.indexOf(n.anchor) === index) placed.push(n.message as unknown as M); });
      return placed;
    };
    const loader = new sdk.DefaultResourceLoader({ cwd: options.workingDirectory, agentDir, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [{ name: 'aimo-execution-surface', hidden: true, factory: api => {
      registry = api;
      api.on('tool_result', event => {
        if (event.toolName !== 'aimo_read_skill') return;
        const text = event.content.find(part => part.type === 'text');
        if (text?.type === 'text') { try { if (JSON.parse(text.text).code) return { isError: true }; } catch { /* Normal non-JSON guidance. */ } }
      });
      api.on('session_before_compact', event => compaction.beforeCompact(event));
      api.on('session_compact', event => { compaction.compacted(event); restoreSkillDigest(event.compactionEntry.id); });
      api.on('session_compact_failed', event => { compaction.compactionFailed(event); });
      api.on('context', async event => {
        const skillDigest = restoreSkillDigest();
        let messages = event.messages.filter(m => !(m.role === 'custom' && (m.customType === 'aimo.experience' || m.customType === 'aimo.skill-digest')));
        if (skillDigest?.type === 'custom_message') messages.unshift({ role: 'custom', customType: 'aimo.skill-digest', content: skillDigest.content, display: false, timestamp: Date.parse(skillDigest.timestamp) });
        // The execution tools are registered for the whole session. A historical activation from the former
        // per-discovery registration must not defer them again, or their first use would move them and rewrite
        // the earlier additional_tools item.
        messages = messages.map(m => {
          if (m.role !== 'toolResult') return m;
          const legacy = m as typeof m & { addedToolNames?: string[] };
          if (!legacy.addedToolNames?.some(name => fixedExecutionTools.has(name))) return m;
          const addedToolNames = legacy.addedToolNames.filter(name => !fixedExecutionTools.has(name));
          const { addedToolNames: _added, ...rest } = legacy;
          return addedToolNames.length ? { ...rest, addedToolNames } : rest;
        });
        // History read results are re-authorized before every request; a revoked one is omitted behind an explicit reset boundary.
        if (options.callbacks.historyResultAllowed) for (let i = 0; i < messages.length; i++) {
          const m = messages[i]!;
          if (m.role !== 'toolResult' || m.toolName !== 'aimo_read_history' || m.isError) continue;
          const known = historyDecisions.get(m.toolCallId);
          let allowed = known !== false;
          if (allowed) { try { allowed = options.callbacks.historyResultAllowed(m.toolCallId); } catch { allowed = false; } }
          historyDecisions.set(m.toolCallId, allowed);
          if (!allowed) { messages[i] = { ...m, content: [{ type: 'text', text: 'Historical conversation content is omitted because it is no longer authorized.' }] }; if (known === true) resetRecall('history_revoked'); }
        }
        messages = drainNotices(messages);
        if (!options.callbacks.learningContext) return { messages };
        let revoked: string | undefined;
        for (let i = 0; i < messages.length; i++) {
          const m = messages[i]!;
          if (m.role !== 'toolResult' || m.toolName !== 'aimo_memory' || m.isError) continue;
          const known = memoryDecisions.get(m.toolCallId);
          const allowed = known === false ? false : !!await options.callbacks.memoryResultAllowed?.(m.toolCallId, m.content);
          memoryDecisions.set(m.toolCallId, allowed);
          if (!allowed) { messages[i] = { ...m, content: [{ type: 'text', text: 'Historical memory content is omitted. Read current authorized experience if needed.' }] }; if (known === true) revoked = 'memory_revoked'; }
        }
        let recalled: string | null | undefined;
        if (learningQuery) { try { recalled = await options.callbacks.learningContext!(learningQuery); } catch { recalled = undefined; } }
        if (recalled === null && recalls.length) revoked ??= 'experience_revoked';
        if (revoked) resetRecall(revoked);
        const keys = recalls.length || typeof recalled === 'string' ? messages.map(messageKey) : [];
        if (typeof recalled === 'string' && recalled && !recalls.some(recall => recall.content === recalled)) recalls.push({ anchor: keys.at(-1), content: recalled, timestamp: Date.now() });
        // A recall whose anchor left the context (compaction) is gone for good; the rest keep their exact place.
        for (let i = recalls.length - 1; i >= 0; i--) if (recalls[i]!.anchor !== undefined && !keys.includes(recalls[i]!.anchor!)) recalls.splice(i, 1);
        if (!recalls.length) return { messages };
        const experience = (recall: typeof recalls[number]) => ({ role: 'custom' as const, customType: 'aimo.experience', content: recall.content, display: false, timestamp: recall.timestamp });
        const placed: typeof messages = recalls.filter(recall => recall.anchor === undefined).map(experience);
        messages.forEach((message, index) => { placed.push(message); for (const recall of recalls) if (recall.anchor !== undefined && keys.indexOf(recall.anchor) === index) placed.push(experience(recall)); });
        return { messages: placed };
      });
      api.on('turn_start', () => { surfaceRefreshedInTurn = false; });
      // Agent core treats a returned value as success. Use Pi's documented
      // result hook to preserve structured Cloud errors as failed tool results.
      api.on('tool_result', event => {
        if (typeof (event.details as { aimoErrorCode?: unknown } | undefined)?.aimoErrorCode === 'string') return { isError: true };
      });
      api.on('turn_end', async event => {
        if (currentRequestId) invalidExamples.completeTurn(currentRequestId);
        planChanged = true;
        // Every pre-request boundary, including between tool rounds (the loop requests again after tool results).
        if (event.toolResults.length) await appendContinuationUpdate(true);
        // SDK argument rejection skips the tool callback entirely. Its result
        // still needs a fresh catalog before the next model turn.
        if (event.toolResults.some(result => result.isError && ['aimo_execute', 'aimo_run_code'].includes(result.toolName)) && !surfaceRefreshedInTurn) await refreshSurface({ reason: 'turn-end:execution-argument-error', reusable: false });
      });
    } }], skillsOverride: () => ({ skills: [], diagnostics: [] }), agentsFilesOverride: () => ({ agentsFiles: [] }), systemPromptOverride: () => coreSkill + (options.workspace?.guidance ?? '') + renderSkillList(skillRegistry, options.workspace?.skills) });
    await loader.reload();
    const { session } = await sdk.createAgentSession({ cwd: options.workspace?.cwd ?? options.workingDirectory, agentDir, resourceLoader: loader, settingsManager: settings, sessionManager: manager, modelRuntime: runtime, ...(onFastTier ? { model: fastModel!, thinkingLevel: options.fastTier!.thinkingLevel } : { ...(model ? { model } : {}), ...(this.configuration.thinkingLevel ? { thinkingLevel: this.configuration.thinkingLevel } : {}) }), noTools: 'builtin', tools: [...baseToolNames, 'aimo_execute', ...(options.callbacks.runCode ? ['aimo_run_code'] : [])], customTools });
    escalationSession = session;
    options.callbacks.workerRegistered?.(runtime,baseToolNames);
    if (options.callbacks.wrapModelStream) session.agent.streamFunction = options.callbacks.wrapModelStream(session.agent.streamFunction);
    compactionStream = session.agent.streamFunction; compactionParent = session;
    let imageSourceRun: string | undefined;
    for (const entry of manager.getBranch()) {
      if (entry.type === 'custom' && entry.customType === 'aimo.run') activeVisualRunId = imageSourceRun = (entry.data as {runId:string}).runId;
      if (entry.type !== 'message') continue;
      if (entry.message.role === 'assistant') for (const part of entry.message.content) {
        if (part.type === 'toolCall' && part.name === 'aimo_read_artifact') {
          try { imageReads.set(part.id, assertContract<ArtifactRef>('ArtifactRef', part.arguments.artifactRef)); } catch { /* Invalid historical calls provide no read evidence. */ }
        }
      }
      if (entry.message.role === 'toolResult' && entry.message.toolName === 'aimo_read_artifact' && !entry.message.isError && entry.message.content.some(part => part.type === 'image')) {
        const ref = imageReads.get(entry.message.toolCallId);
        if (ref) options.callbacks.artifactRead?.(entry.message.toolCallId, ref, imageSourceRun);
      }
    }
    let currentMessageId = id(); let offset = 0;
    let modelStarted = 0; let firstTextMs: number | undefined;
    // Tools run after their assistant message ends, so this is the size of the turn that asked for them.
    let turnOutputTokens = 0;
    const toolStarted = new Map<string, number>();
    const fingerprint = requestFingerprinter();
    const streamFunction=session.agent.streamFunction;
    const defaultCompactionStream = compaction.defaultStream(streamFunction);
    session.agent.streamFunction=(model,context,streamOptions)=>{
      if (compaction.isDefaultCompacting()) return defaultCompactionStream(model,context,streamOptions);
      const requestId=id();currentRequestId=requestId;requestObserved=false;requestFailed=false;
      observe({kind:'request_start',requestId,startedAt:now()});
      const onPayload=streamOptions?.onPayload;
      return streamFunction(model,context,{...streamOptions,onPayload:async(payload,model)=>{
        const replacement=await onPayload?.(payload,model);
        try{observe({...fingerprint(replacement??payload),requestId,observedAt:now()});requestObserved=true;}
        catch{requestFailed=true;observe({kind:'request_missing',requestId,reason:'observation_failed'});}
        return replacement;
      }});
    };
    const unsubscribe = session.subscribe(event => {
      if (event.type === 'turn_start') { modelStarted = performance.now(); firstTextMs = undefined; if (!onFastTier) refuseFastTurn = false; options.callbacks.modelTurn(); }
      // A call that declares a plan step is attributed after its declaration applies (see `declared`), to that step.
      if (event.type === 'tool_execution_start') { toolStarted.set(event.toolCallId, performance.now()); if (event.toolName !== 'todo' && !(options.callbacks.declare && (event.args as { declarations?: { plan?: unknown } } | undefined)?.declarations?.plan)) options.callbacks.activity?.(event.toolCallId, event.toolName); }
      if (event.type === 'tool_execution_end') {
        const wasInvoked = invoked.delete(event.toolCallId);
        invalidExamples.record({ kind: 'tool', toolCallId: event.toolCallId, requestId: currentRequestId, name: event.toolName, durationMs: 0, isError: event.isError, source: wasInvoked ? 'cloud' : 'sdk', code: event.result?.details?.aimoErrorCode, category: event.result?.details?.aimoErrorCategory });
        observe({ kind: 'tool', toolCallId:event.toolCallId,requestId:currentRequestId,startedAt:new Date(Date.now()-(performance.now()-(toolStarted.get(event.toolCallId)??performance.now()))).toISOString(), name: event.toolName, durationMs: event.durationMs ?? performance.now() - (toolStarted.get(event.toolCallId) ?? performance.now()), isError: event.isError, source: wasInvoked ? 'cloud' : 'sdk', code: event.result?.details?.aimoErrorCode, category: event.result?.details?.aimoErrorCategory, role: toolRole(event.toolName), outputTokens: turnOutputTokens });
        toolStarted.delete(event.toolCallId);
      }
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        // Pi may still dispatch tool calls attached to a length-limited message.
        // Stop the active SDK turn before those incomplete calls reach any tool.
        if (event.message.stopReason === 'length') void session.abort().catch(() => undefined);
        if(currentRequestId && !requestObserved && !requestFailed)observe({kind:'request_missing',requestId:currentRequestId,reason:'unsupported'});
        const usage = event.message.usage;
        turnOutputTokens = usage.output;
        observe({ kind: 'model', task: { effort: session.thinkingLevel }, requestId:currentRequestId,startedAt:new Date(Date.now()-(performance.now()-modelStarted)).toISOString(),provider: event.message.provider, model: event.message.model, stopReason: event.message.stopReason, failureKind: classifyModelFailure(event.message.stopReason, event.message.errorMessage), durationMs: event.message.durationMs ?? performance.now() - modelStarted, firstTextMs, inputTokens: usage.input, cacheReadTokens: usage.cacheRead, outputTokens: usage.output, reasoningTokens: (usage as typeof usage & { reasoning?: number }).reasoning });
      }
      if (event.type === 'message_start' && event.message.role === 'assistant') {
        currentMessageId = id(); offset = 0; options.callbacks.messageStarted?.(currentMessageId);
        // Pi owns this mapping entry as part of the transcript, before publishing deltas.
        manager.appendCustomEntry('aimo.message', { messageId: currentMessageId, timestamp: event.message.timestamp, role: event.message.role });
      }
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        firstTextMs ??= performance.now() - modelStarted;
        options.callbacks.delta(currentMessageId, event.assistantMessageEvent.delta, offset); offset += event.assistantMessageEvent.delta.length;
      }
      // Pi persists message_end after notifying subscribers; project only after its stack returns.
      if (event.type === 'message_end') queueMicrotask(() => {
        syncPiTranscript(manager);
        if (event.message.role === 'toolResult' && !event.message.isError && (event.message.toolName.startsWith('aimo_subagent_') || event.message.toolName === 'aimo_delegate')) {
          const ids = (event.message.details as { workerReceiptIds?: unknown } | undefined)?.workerReceiptIds;
          if (Array.isArray(ids) && ids.every(value => typeof value === 'string')) {
            for (const key of ids) deliveredWorkers.add(key);
            options.callbacks.workerAcknowledged?.(ids);
          }
        }
        if (event.message.role === 'toolResult' && (event.message.toolName === 'aimo_read_artifact' || event.message.toolName === 'aimo_execute' || event.message.toolName === 'aimo_run_code') && !event.message.isError && event.message.content.some(part => part.type === 'image')) {
          // The receipt follows delivery, never the attempt: an image the model never received is not evidence.
          const ref = ['aimo_execute', 'aimo_run_code'].includes(event.message.toolName) ? attachedExecutionImage.get(event.message.toolCallId) : imageReads.get(event.message.toolCallId);
          if (ref) {
            options.callbacks.artifactRead?.(event.message.toolCallId, ref);
            observe({ kind: 'task_stage', id: id(), parentId: event.message.toolCallId, toolCallId: event.message.toolCallId, requestId: currentRequestId,
              stage: 'image_delivery', startedAt: now(), durationMs: 0, status: 'succeeded', task: { evidenceRefs: [ref] } });
          }
        }
        options.callbacks.syncHistory();
      });
    });
    const deliveredWorkers = new Set<string>();
    for (const entry of manager.getBranch()) if (entry.type === 'message' && entry.message.role === 'toolResult' && !entry.message.isError && (entry.message.toolName.startsWith('aimo_subagent_') || entry.message.toolName === 'aimo_delegate')) {
      const ids = (entry.message.details as { workerReceiptIds?: unknown } | undefined)?.workerReceiptIds;
      if (Array.isArray(ids)) for (const key of ids) if (typeof key === 'string') deliveredWorkers.add(key);
    }
    for (const entry of manager.getBranch()) if (entry.type === 'custom_message' && entry.customType === 'aimo.worker-results') {
      try { const data = JSON.parse(typeof entry.content === 'string' ? entry.content : ''); for (const item of data.results ?? []) if (typeof item.id === 'string') deliveredWorkers.add(item.id); } catch { /* Invalid historical metadata is not a receipt. */ }
    }
    const deliverWorkers = async (): Promise<number> => {
      const pending = options.callbacks.workerInbox?.() ?? [];
      const fresh = pending.filter(item => !deliveredWorkers.has(item.id));
      if (fresh.length) {
        await session.sendCustomMessage({ customType: 'aimo.worker-results', content: JSON.stringify({ results: fresh }), display: false }, { triggerTurn: false });
        syncPiTranscript(manager);
        for (const item of fresh) deliveredWorkers.add(item.id);
      }
      options.callbacks.workerAcknowledged?.(pending.map(item => item.id));
      return fresh.length;
    };
    // D8: a completed compaction may have removed earlier catalogs from the context, so they are sent in full again.
    session.subscribe(event => { if (event.type === 'compaction_end' && event.result && !event.aborted) { catalogs.advance(); references.advance(); } });
    /**
     * The frozen projection is never regenerated; its facts' later changes are appended as messages. Outbox: an update is
     * acknowledged only once its transcript entry exists (message_end below, or found in the branch on reopen).
     */
    const deliveredUpdates = new Set<string>(), queuedUpdates = new Set<string>();
    const updateIds = (entry: { details?: unknown }) => { const ids = (entry.details as { updateIds?: unknown } | undefined)?.updateIds; return Array.isArray(ids) ? ids.filter((value): value is string => typeof value === 'string') : []; };
    for (const entry of manager.getBranch()) if (entry.type === 'custom_message' && entry.customType === 'aimo.continuation-update') for (const key of updateIds(entry)) deliveredUpdates.add(key);
    if (deliveredUpdates.size) options.callbacks.continuationAcknowledged?.([...deliveredUpdates]);
    session.subscribe(event => {
      if (event.type !== 'message_end' || event.message.role !== 'custom' || event.message.customType !== 'aimo.continuation-update') return;
      const ids = updateIds(event.message); for (const key of ids) { deliveredUpdates.add(key); queuedUpdates.delete(key); }
      if (ids.length) queueMicrotask(() => options.callbacks.continuationAcknowledged?.(ids));
    });
    /**
     * Between tool rounds the update is steered: Pi injects it into the running loop before its next request and persists it
     * on message_end. A context-only message queued during streaming would enter the session state but not the running
     * loop, and be inserted before later items on the next rebuild, rewriting already-sent input.
     */
    appendContinuationUpdate = async (inLoop = false) => {
      const fresh = (options.callbacks.continuationUpdates?.() ?? []).filter(item => !deliveredUpdates.has(item.id) && !queuedUpdates.has(item.id));
      if (!fresh.length) return;
      for (const item of fresh) queuedUpdates.add(item.id);
      await session.sendCustomMessage({ customType: 'aimo.continuation-update', content: canonicalJson({ updates: fresh.map(item => item.update), note: 'State changes of facts listed in this run\'s continuation projection. The projection itself is unchanged.' }), display: false, details: { updateIds: fresh.map(item => item.id) } }, { triggerTurn: inLoop && session.isStreaming });
    };
    /**
     * Parent turns are not spent on state AiMo already holds: the untargeted discovery, the working set and the visual
     * obligations go into the context before the first turn (the plan is `aimo.plan`). Each read is bounded; one that
     * is late or fails is reported as unavailable and the model can still call its tool.
     */
    const sendPreflight = async (): Promise<void> => {
      const bounded = <T>(work: Promise<T>): Promise<T | undefined> => Promise.race([work.catch(() => undefined),
        new Promise<undefined>(resolve => { (setTimeout(resolve, PREFLIGHT_TIMEOUT_MS) as unknown as { unref?(): void }).unref?.(); })]);
      // Queued like aimo_discover, so a late result never races a model discovery; visual state is read after its effects.
      const discovered = discoveryQueue.then(() => options.callbacks.discover());
      discoveryQueue = discovered.catch(() => undefined);
      const [discovery, workingSet] = await Promise.all([bounded(discovered.then(compactDiscovery)), options.callbacks.workingSet ? bounded(options.callbacks.workingSet()) : Promise.resolve(undefined)]);
      // A discovery still running may yet change visual state, so its list is not reported until discovery has finished.
      const visual = !options.callbacks.visualReview ? [] : discovery === undefined ? undefined : await bounded(options.callbacks.visualReview({ action: 'list' }));
      let creation: unknown; try { creation = options.callbacks.creationHint?.(); } catch { creation = undefined; }
      await session.sendCustomMessage({ customType: 'aimo.preflight', content: preflightContent(now(), discovery, workingSet, visual, creation), display: false }, { triggerTurn: false });
    };
    const hasRecoveryMessage = (customType: string, runId: string): boolean => manager.getBranch().some(entry => entry.type === 'custom_message' && entry.customType === customType && (entry.details as { runId?: string } | undefined)?.runId === runId);
    return {
      deliverWorkers,
      hasTargetRecoveryResolved: runId => hasRecoveryMessage('aimo.target-recovery-resolved', runId),
      hasTargetRecoveryExplained: runId => hasRecoveryMessage('aimo.target-recovery', runId),
      prompt: async (text, context) => {
        activeVisualRunId = context.runId;
        briefDraft = context.frozenInput.intent.startsWith(BRIEF_ANCHOR_SEED);
        deliveryDeclaration = {};
        if (!this.configuration.provider || !this.configuration.model || !runtime.hasConfiguredAuth(this.configuration.provider)) fail(503, 'model_not_configured', 'capability', 'Configure an explicit Pi provider, model and credential before running a task.');
        manager.appendCustomEntry('aimo.run', { runId: context.runId, contextHash: digest(context) });
        learningQuery = text;
        // Domain context uses Pi's own custom entries; credentials remain in callback closures.
        await session.sendCustomMessage({ customType: 'aimo.context', content: canonicalJson(context), display: false }, { triggerTurn: false });
        if (context.authorizedDeviceFileRefs?.length) await session.sendCustomMessage({ customType: 'aimo.device-inputs', content: 'The device-only inputs in this context are retained on their selected execution device. Use deviceFileBindings only for a declared host file parameter. These originals are not cloud artifacts: aimo_read_artifact cannot read them. If analysis needs original bytes in Cloud, request explicit synchronization or reselection; never pretend that file IDs are artifact IDs or local filesystem paths.', display: false }, { triggerTurn: false });
        await session.sendCustomMessage({ customType: 'aimo.model', content: `Configured model for this session: ${onFastTier ? `${options.fastTier!.provider}/${options.fastTier!.model} (fast tier; generation-scale calls switch to ${this.configuration.provider}/${this.configuration.model})` : `${this.configuration.provider}/${this.configuration.model}`}. Do not invent a different identity or claim that a chat request changed configuration. Historical identities require actual run records.`, display: false }, { triggerTurn: false });
        await persistPlan();
        await appendContinuationUpdate();
        if (options.preflight) await sendPreflight();
        if (context.targetRecovery?.status === 'awaiting_confirmation' && !hasRecoveryMessage('aimo.target-recovery', context.runId))
          await session.sendCustomMessage({ customType: 'aimo.target-recovery', content: '存在未解决的 aimo.target-recovery 时：第一条回复先用用户使用的语言说明原文档当前不可用、列出可用文档，告诉用户在任务卡上选择文档，或在 Rhino 打开原文件后点『刷新』；可以用历史执行证据回答用户的问题；不得声称某个当前文档就是原文档；不得调用宿主执行、提问、生成模型或工作集工具；说明完毕即结束本轮，不调用 aimo_complete。\n' + canonicalJson(context.targetRecovery), display: false, details: { runId: context.runId } }, { triggerTurn: false });
        await refreshSurface();
        await deliverWorkers();
        await session.prompt(text, { expandPromptTemplates: false });
        options.callbacks.syncHistory();
      },
      continue: async guidance => {
        await persistPlan();
        await deliverWorkers();
        await appendContinuationUpdate();
        await session.sendCustomMessage({ customType: 'aimo.continuation', content: guidance, display: false }, { triggerTurn: true });
        options.callbacks.syncHistory();
      },
      resolveTargetRecovery: async (runId, guidance) => {
        await persistPlan();
        await deliverWorkers();
        await appendContinuationUpdate();
        await session.sendCustomMessage({ customType: 'aimo.target-recovery-resolved', content: guidance, display: false, details: { runId } }, { triggerTurn: true });
        options.callbacks.syncHistory();
      },
      seal: runId => sealRun(manager, runId),
      abort: () => session.abort(),
      dispose: () => { unsubscribe(); session.dispose(); },
    };
  }
}
