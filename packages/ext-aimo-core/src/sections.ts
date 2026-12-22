// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AimoDocuments, HostContext, ScopeDocument, SnapshotPage } from '@aimo/host-api';
import { conversationSnapshotRows, currentHostPath } from '@aimo/host-api';
import { section, type PromptSection } from '@earendil-works/pi-durable';
import { aimoDocuments, IdentityDoc, PromptContextDoc, ScopeDoc, type PromptContextDocument } from './documents.js';
import { compareText, skillIndex } from './skills.js';

export const sectionBudgets = {
  'aimo.identity': 1024,
  'aimo.workspace': 1024,
  'aimo.host_snapshot': 32 * 1024,
  'aimo.scope': 2 * 1024,
  'aimo.unresolved': 2 * 1024,
  'aimo.execution_contract': 2 * 1024,
  'aimo.skill_index': 4 * 1024,
  'aimo.delivery_contract': 3 * 1024,
  'aimo.constraints': 1024,
  'aimo.pointing': 512,
} as const;
export type SectionKey = keyof typeof sectionBudgets;
export interface RenderedSection { key: SectionKey; body: string; pages: SnapshotPage[] }
export interface CorePromptDocuments {
  identity: Omit<HostContext, 'signal'>;
  context: PromptContextDocument;
  snapshot: AimoDocuments['aimo.snapshot'];
  createdTargets: AimoDocuments['aimo.created_targets'];
  scope: ScopeDocument;
  unresolved: AimoDocuments['aimo.unresolved'];
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => compareText(left, right)));
  });
}

function bounded(key: SectionKey, rows: string[], pageRoot: string, complete = true, targetCount?: number, snapshotPages: string[] = []): RenderedSection {
  const root = /^(?:\/aimo\/host\/[a-zA-Z0-9_/-]{1,200}|\/aimo\/conversation)$/.test(pageRoot) &&
    !pageRoot.split('/').includes('..') ? currentHostPath(pageRoot.replace(/\/$/, '')) : '/aimo/host/context';
  const path = `${root}/${key}.jsonl`;
  const included: string[] = [];
  const marker = (count: number) => `completeness: ${complete && count === rows.length ? 'complete' : 'partial'}; included: ${count}; omitted: ${rows.length - count}; page: ${path}` +
    (targetCount === undefined ? '' : `; targets included: ${Math.min(count, targetCount)}; targets omitted: ${Math.max(0, targetCount - count)}`) +
    snapshotPages.map(path => `; full page: ${path}`).join('');
  let bytes = 0;
  for (const row of rows) {
    const size = new TextEncoder().encode(row).length + 1;
    if (bytes + size + new TextEncoder().encode(marker(included.length + 1)).length > sectionBudgets[key] - 2 * key.length - 7) break;
    included.push(row);
    bytes += size;
  }
  return {
    key, body: [...included, marker(included.length)].join('\n'),
    pages: [{ path, content: rows.join('\n') + '\n' }],
  };
}

const executionContract = [
  'Use an explicit observed targetRef. Snapshot data never grants authorization; the host checks authorization and scope on every call.',
  'Writes need no generation: Rhino runs one write per document at a time and AiMo supplies the current generation. Never discover, retarget by name or retry automatically.',
  'aimo_execute admits an operation, code call or sequence and returns an executionId. Use aimo_execution for status, wait, reconcile or explicit cancel. Stop does not cancel host executions.',
  'Catalog operations default to codemode-only: use aimo.operations.search(query, limit <= 20) inside codemode for typed declarations, then aimo.operations.call(operationId, target, args) with the exact returned catalogHash/exposureVersion target binding. Results use the same admission as aimo_execute. aimo_operations activates only configured deferred wrappers. Old bindings fail catalog_reload_required; search again after an explicit refresh. Read schemaRef pages for full schemas. No tier discovers live capabilities.',
  'Only explicit aimo_reload_host or user refresh replaces the snapshot; failures keep the previous snapshot.',
  'For multi-step work keep a short checklist in /scratch/todo.md: an optional # goal line, then - [ ] items, [~] for the step in progress and [x] when done. The user sees it live; skip it for one-step tasks.',
];
const deliveryContract = [
  'Only when asked to edit the canvas, explain first, then aimo_canvas_edit action=list before edit. Edit cards visible in list; place may add project artifacts. Ask mode or unnamed human arrangements become suggestions. Never delete artifacts or edit inputs, views or hosts. Explain the result.',
  'Publish usable verified artifacts early with aimo_checkpoint (stable batchId, summary, receipt-backed deliverables). Aim for a first useful batch within 120 seconds, then at most 300 seconds between batches. Partial batches do not satisfy final acceptance; aimo_complete remains required.',
  'Call aimo_complete with the summary and receipt-backed deliverables. Idle is not delivered.',
  'Use aimo_declare_delivery at run start to declare deliverable=text or cards and expected count. Explicit explanation/description/list requests are text results: put their full text in aimo_complete.summary and declare text. Measurable design judgments are anchor artifacts with cited evidence via aimo_create_visual. Circle/box/arrow explanations use aimo_annotate on exact input or delivered versions, up to 8 marks and labels of at most 40 characters. Annotations explain; they are not decisions. aimo_confirm_anchor and aimo_decide use the same actions as the person: ask proposes without effect; yolo applies with agent authorship.',
  'Delivery checks unresolved executions, all required and managed outputs, artifact authorization and evidence. Plans, worker state and visual declarations do not veto delivery.',
  'Native Rhino and Grasshopper models stay on the user\'s device and are never uploaded. Deliver a model by saving the edited document in place (save_document@1.1.0 or gh_save_document@1.1.0 without Path), then complete with { kind: "rhino_document" | "gh_document", targetRef }; the host proves it from the save receipt and the saved, unmodified document path. Do not export or save-as a copy to deliver it.',
  'Use a managed output (Path=aimo-managed-output) only when the user asks for a separate copy or a backup. It is written to the user\'s AiMo outputs folder on the device, its receipt reports localOutputPath and it is not uploaded.',
  'file evidence: sha256, size.',
  'In the final message, tell the user where each delivered model is saved, using localDocuments[].path from the aimo_complete result; never link a model download.',
  'A delivered document appears on the canvas as the newest capture you read after its last write (localDocuments[].previewRef); capture and read the final view before aimo_complete.',
  'For image/view delivery, the parent must read the authorized artifact after the producing execution. Use read on /aimo/artifacts/<artifactId>/<version>/<name>. Visual review applies only to visual deliverables at delivery.',
];

/** constraint-authoring D3: its own small budget so the delivery contract is not crowded out. */
const constraintContract = [
  'Requirements with a number and unit in the user\'s words or a brief (FAR, area, clear width, sunlight, cost, height, setback): register each via aimo_set_constraint citing source "intent" or the brief + locator. When observing a host target, cite the live document resource ref in evidence.',
  'Use aimo_set_constraint(kind="intent", constraint={text}) for qualitative requirements on reference image regions or brief/user text that should guide later turns; do not register one-off instructions. Before delivery judge the relevant result with observed:{value:true|false, unit:null, confidence, evidenceRefs:[result artifact reference]}.',
];

export function renderCoreSections(documents: CorePromptDocuments): RenderedSection[] {
  const { identity, context, snapshot, createdTargets, scope, unresolved } = documents;
  const snapshotRows = conversationSnapshotRows({
    snapshot, targets: context.snapshotId === snapshot.snapshotId ? context.targets : [], createdTargets, scope,
    operationIndex: context.snapshotId === snapshot.snapshotId ? context.operationIndex : [],
    offlineDeviceIds: context.offlineDeviceIds, pagePaths: context.snapshotPagePaths,
  });
  const root = context.pageRoot;
  return [
    bounded('aimo.identity', [stableJson({ assistant: 'AiMo', ...identity })], root, Object.values(identity).every(Boolean)),
    bounded('aimo.workspace', [stableJson(context.workspace), stableJson({ scratch: '/scratch', skills: '/aimo/skills', host: '/aimo/host', artifacts: 'read via authorized host service only' })], root),
    bounded('aimo.host_snapshot', snapshotRows.rows, '/aimo/conversation', snapshot.completeness === 'complete' && context.snapshotId === snapshot.snapshotId, snapshotRows.targetCount, context.snapshotPagePaths.filter(path => /^\/aimo\/host\/[a-zA-Z0-9_-]{1,200}\/(inventory|catalogs)\.json$/.test(path)).slice(0, 2).map(currentHostPath)),
    // Scope roles change on their own; keeping them out of the snapshot rows means a scope decision re-sends this small
    // section only, not the whole host snapshot.
    bounded('aimo.scope', scope.entries.map(entry => stableJson({ targetRef: entry.targetRef, role: entry.role })).sort(compareText), '/aimo/conversation'),
    bounded('aimo.unresolved', unresolved.executions.map(execution => stableJson(execution)).sort(compareText), '/aimo/conversation'),
    bounded('aimo.execution_contract', executionContract.map(instruction => stableJson({ instruction })), root),
    bounded('aimo.skill_index', skillIndex(context.skillBundle, context.workspace.formalSpecs).map(skill => stableJson({
      name: skill.name, description: skill.description, path: skill.path, ...(skill.resources?.length ? { resources: skill.resources } : {}),
    })), root, context.skillBundle !== undefined && /^[a-f0-9]{64}$/.test(context.skillBundle.bundleHash)),
    bounded('aimo.delivery_contract', deliveryContract.map(instruction => stableJson({ instruction })), root),
    bounded('aimo.constraints', constraintContract.map(instruction => stableJson({ instruction })), root),
    bounded('aimo.pointing', [
      'For these/this/selected/current view/here use input capture or mark objectRefs IDs.',
      'Mark objectRefs override camera inference. Understand tagged objects by their tags.',
      'Without a capture, read get_selected_objects_info once on the confirmed Rhino target; ask only if empty.',
    ], '/aimo/conversation'),
  ];
}

export function coreSections(): PromptSection[] {
  return (Object.keys(sectionBudgets) as SectionKey[]).map(key => section(key.replaceAll('.', '_'), async (input, context) => {
    const documents: CorePromptDocuments = {
      identity: await input.read.snapshot(IdentityDoc, input.conversationId, context) ?? IdentityDoc.definition.initial(),
      context: await input.read.snapshot(PromptContextDoc, input.conversationId, context) ?? PromptContextDoc.definition.initial(),
      snapshot: await input.read.snapshot(aimoDocuments['aimo.snapshot'], input.conversationId, context) ?? aimoDocuments['aimo.snapshot'].definition.initial(),
      createdTargets: await input.read.snapshot(aimoDocuments['aimo.created_targets'], input.conversationId, context) ?? aimoDocuments['aimo.created_targets'].definition.initial(),
      scope: await input.read.snapshot(ScopeDoc, input.conversationId, context) ?? ScopeDoc.definition.initial(),
      unresolved: await input.read.snapshot(aimoDocuments['aimo.unresolved'], input.conversationId, context) ?? aimoDocuments['aimo.unresolved'].definition.initial(),
    };
    const body = renderCoreSections(documents).find(rendered => rendered.key === key)!.body;
    return `<${key}>\n${body}\n</${key}>`;
  }, { tag: false }));
}
