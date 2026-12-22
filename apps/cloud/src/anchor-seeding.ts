// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, CanvasTaskArea, CanvasVisualAction, CanvasVisualActionReceipt } from '@aimo/contracts';
import { canonicalJson, isIfcClass } from '@aimo/contracts';
import type { Actor } from './auth.js';
import { readFile } from 'node:fs/promises';
import { ANCHOR_MEDIA_TYPE, constraintOutputs, type AnchorPublicationRecord, type AnchorSourceRef } from './anchor-entities.js';
import type { RunRecord } from './records.js';
import { briefAnchorBatchEnabled, freezeBriefAnchorCandidate } from './brief-anchor-batch.js';
import { anchorDraftGuidance } from './anchor-draft-contract.js';
import type { AiMoSessionService } from './sessions.js';
import type { ConversationModelPort } from './conversation-model-port.js';
import { SANDBOX_NODE } from './sandbox/contract.js';
import { digest, fail, id, now } from './store.js';

/** Sent through the existing canvas visual-action endpoint; no wire schema or new endpoint. */
export const REDRAFT_BRIEF_ANCHORS = '/aimo/redraft-brief-anchors';
export const BRIEF_ANCHOR_SEED = '[aimo.brief-anchors]';
export interface BriefSpec { name: string; content: string }
export interface BriefRequirement { anchorId: string; spec: string; title: string; text: string; /** Where an input-derived requirement was said: the run intent or the uploaded text. */ source?: AnchorSourceRef | { kind: 'intent'; runId: string }; target?: { type: 'rhino.objects'; query: { userStrings: Record<string, string> } } }
export interface BriefInput { source: NonNullable<BriefRequirement['source']>; label: string; text: string }
interface SeedCache { fingerprint: string; status: 'empty' | 'running' | 'succeeded' | 'failed'; runId?: string; anchorIds: string[]; artifactRefs: ArtifactRef[]; at: string }

const quantitative = /(?:\b\d+(?:\.\d+)?\b|[一二三四五六七八九十百千万]+(?:个|项|层|米|张|处)|at least|at most|exactly|minimum|maximum|no more than|不超过|不少于|至少|至多|是否满足)/iu;

/** Scenario ordinals count every scenario, so filtering qualitative ones does not change identities. */
export function briefRequirements(specs: readonly BriefSpec[]): BriefRequirement[] {
  return [...specs].sort((a, b) => a.name.localeCompare(b.name)).flatMap(spec => {
    const result: BriefRequirement[] = [];
    let ordinal = 0;
    for (const block of spec.content.replace(/```[^\n]*\n[\s\S]*?```/g, '').split(/^### Requirement:\s*/m).slice(1)) {
      const [requirement, ...scenarios] = block.split(/^#### Scenario:\s*/m);
      if (!/\bSHALL\b/.test(requirement!)) { ordinal += scenarios.length || 1; continue; }
      for (const scenario of scenarios.length ? scenarios : ['']) {
        ordinal++;
        const text = `${requirement!.trim()}\n\n${scenario.trim()}`.trim();
        if (!quantitative.test(text)) continue;
        result.push({ anchorId: `brief:${spec.name}:${ordinal}`, spec: spec.name, title: (scenario || requirement!).split('\n')[0]!.trim().slice(0, 160), text });
      }
    }
    return result;
  });
}

/** A number with a unit, or a ratio named by its term: what a brief sentence must carry to become a draft constraint. */
const measured = /(?:\d+(?:\.\d+)?\s*(?:m²|㎡|m2|m³|平方米|平米|立方米|mm|cm|km|(?:(?:square|cubic)\s+)?(?:milli|centi|kilo)?met(?:er|re)s?\b|m\b|米|毫米|公里|%|％|层|小时|h\b|hours?|万元|元|亿|°|度|栋|户|个车位|车位|辆|人|kWh|lx)|(?:容积率|建筑密度|绿地率|覆盖率|FAR|plot ratio|coverage)\D{0,12}\d)/iu;

/**
 * Quantified requirements in real inputs (constraint-authoring 12.4): one per sentence that carries a number with a
 * unit. Identities hash the sentence, so editing other text keeps them; the same sentence in two inputs is one draft.
 */
export function inputRequirements(inputs: readonly BriefInput[]): BriefRequirement[] {
  const result = new Map<string, BriefRequirement>();
  for (const input of inputs) for (const raw of input.text.replace(/```[\s\S]*?```/g, '').split(/[\n。；;！？!?]+|(?<=\.)\s+/u)) {
    const text = raw.replace(/^(?:[\s>*#\-–•]+|\d+[.)]\s+)+/u, '').trim().replace(/\s+/g, ' ');
    if (text.length < 4 || text.length > 400 || !measured.test(text) && !ifcConstraintTarget(text)) continue;
    const anchorId = `brief:input:${digest(text.toLowerCase()).slice(7, 23)}`;
    if (!result.has(anchorId)) result.set(anchorId, { anchorId, spec: input.label, title: text.slice(0, 160), text, source: input.source, ...(ifcConstraintTarget(text) ? { target: ifcConstraintTarget(text) } : {}) });
  }
  return [...result.values()].slice(0, 128);
}
const TEXT_MEDIA = new Set(['text/plain', 'text/markdown']);
/** Bounds on what one task-area read may pull in as uploaded briefs, applied before any file is read. */
export const BRIEF_INPUT_LIMITS = { fileBytes: 262144, files: 32, totalBytes: 1048576 } as const;
interface InputPlan { key: string; intents: BriefInput[]; uploads: Array<{ artifactRef: ArtifactRef; label: string }> }

// A service-owned sandbox read, bounded and refusing links outside /project. Never read the host copy.
const SPEC_SCRIPT = `
const fs = require('fs'), path = require('path'), root = '/project';
const base = path.join(root, 'openspec/specs');
function inside(file) { const real = fs.realpathSync(file); if (!real.startsWith(root + '/')) throw new Error('outside_project'); return real; }
const specs = []; let bytes = 0;
if (fs.existsSync(base)) for (const name of fs.readdirSync(inside(base)).sort()) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) continue;
  const file = path.join(base, name, 'spec.md'); if (!fs.existsSync(file)) continue;
  const real = inside(file), size = fs.statSync(real).size;
  if (size > 262144 || (bytes += size) > 2097152 || specs.length >= 128) throw new Error('brief_spec_limit');
  specs.push({name, content: fs.readFileSync(real, 'utf8')});
}
process.stdout.write(JSON.stringify(specs));
`;

/** One project-owned batch, with durable results and in-flight admission shared across reads. */
export class AnchorSeeding {
  private readonly pending = new Map<string, Promise<CanvasVisualActionReceipt | undefined>>();
  private readonly redrafts = new Map<string, { hash: string; work: Promise<CanvasVisualActionReceipt> }>();
  constructor(private readonly service: AiMoSessionService, private readonly watch: (area: CanvasTaskArea) => void, private readonly runtime?: Pick<ConversationModelPort, 'createBackground' | 'submitBackground'>, private readonly fixture?: { briefAnchorBatch?: boolean }) {}

  /** Extracted input requirements per project, keyed by the immutable inputs they came from; derived, never persisted. */
  private readonly extracted = new Map<string, { key: string; requirements: BriefRequirement[] }>();

  /**
   * The project's real inputs: user intents of finished turns in this area that did not register constraints
   * themselves, and uploaded text / Markdown briefs. PDFs need a text sibling (12.4b); the server extracts none.
   * Uploads are exact immutable versions, so their refs and content hashes identify the input without reading it;
   * the file count and total bytes are capped here, before anything is read.
   */
  private plan(area: CanvasTaskArea): InputPlan {
    const intents = area.runRefs.flatMap(runId => {
      const record = this.service.store.get<RunRecord>('run', runId);
      const intent = record?.run.frozenInput.intent ?? '';
      if (!record || record.run.phase !== 'terminal' || intent.startsWith(BRIEF_ANCHOR_SEED) || intent.startsWith('/aimo/') || constraintOutputs(this.service.store, runId).length) return [];
      return [{ source: { kind: 'intent' as const, runId }, label: 'intent', text: intent }];
    });
    const uploads: Array<{ artifactRef: ArtifactRef; label: string; hash: string }> = [];
    let bytes = 0;
    for (const artifact of this.service.artifacts.list(area.projectId)) {
      if (uploads.length >= BRIEF_INPUT_LIMITS.files) break;
      if (artifact.origin !== 'uploaded' || artifact.availability !== 'available' || artifact.size > BRIEF_INPUT_LIMITS.fileBytes || bytes + artifact.size > BRIEF_INPUT_LIMITS.totalBytes
        || !(TEXT_MEDIA.has(artifact.mediaType) || /\.(?:txt|md|markdown)$/i.test(artifact.name) && !artifact.mediaType.startsWith('text/vnd.aimo.'))) continue;
      bytes += artifact.size;
      uploads.push({ artifactRef: { artifactId: artifact.artifactId, version: artifact.version }, label: artifact.name, hash: artifact.contentHash });
    }
    const key = digest({ intents: intents.map(input => [input.source.runId, digest(input.text)]), uploads: uploads.map(upload => [upload.artifactRef, upload.hash, upload.label]) });
    return { key, intents, uploads: uploads.map(({ artifactRef, label }) => ({ artifactRef, label })) };
  }

  /** Requirements from the real inputs; unchanged inputs reuse the earlier extraction without reading any file. */
  private async extractedInputs(area: CanvasTaskArea): Promise<BriefRequirement[]> {
    const plan = this.plan(area), cached = this.extracted.get(area.projectId);
    if (cached?.key === plan.key) return cached.requirements;
    let complete = true;
    const uploads = (await Promise.all(plan.uploads.map(async ({ artifactRef, label }) => {
      try { return [{ source: { kind: 'artifact' as const, artifactRef }, label, text: await readFile(this.service.artifacts.path(artifactRef), 'utf8') }]; } catch { complete = false; return []; }
    }))).flat();
    const requirements = inputRequirements([...plan.intents, ...uploads]);
    // An unreadable upload is retried on the next read rather than cached as absent.
    if (complete) this.extracted.set(area.projectId, { key: plan.key, requirements });
    return requirements;
  }

  open(actor: Actor, area: CanvasTaskArea): void {
    if (!this.service.options.projectWorkspace || (!this.runtime?.createBackground || !this.runtime?.submitBackground) || actor.kind !== 'user') return;
    this.settle(area.projectId);
    if (this.pending.has(area.projectId)) return;
    const pending = this.seed(actor, area, false);
    this.pending.set(area.projectId, pending);
    void pending.catch(error => {
      try { this.service.store.put('brief_anchor_seed_error', area.projectId, { at: now(), message: error instanceof Error ? error.message : String(error) }); } catch { /* Opening remains available. */ }
    }).finally(() => { if (this.pending.get(area.projectId) === pending) this.pending.delete(area.projectId); });
  }

  async redraft(actor: Actor, area: CanvasTaskArea, action: CanvasVisualAction): Promise<CanvasVisualActionReceipt> {
    const clientRequestId = action.clientRequestId;
    const key = canonicalJson([area.areaId, actor.kind === 'user' ? actor.principalId : '', clientRequestId]);
    const prior = this.priorRedraft(actor, area, action);
    if (prior) return prior;
    const underway = this.redrafts.get(key);
    if (underway) { if (underway.hash !== digest(action)) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.'); return underway.work; }
    const work = (async () => {
      // Join an admission already in progress; an active batch is never duplicated by a refresh.
      const joined = this.pending.get(area.projectId);
      if (joined) await joined;
      const newer = this.pending.get(area.projectId);
      if (newer && newer !== joined) await newer;
      const accepted = this.priorRedraft(actor, area, action);
      if (accepted) return accepted;
      const pending = this.seed(actor, area, true, clientRequestId);
      this.pending.set(area.projectId, pending);
      try {
        const receipt = await pending;
        if (!receipt) fail(409, 'brief_anchors_unavailable', 'validation', 'No unconfirmed quantitative brief requirements are available to draft.');
        this.service.store.put('brief_anchor_redraft', key, { hash: digest(action), receipt });
        return receipt;
      } finally { if (this.pending.get(area.projectId) === pending) this.pending.delete(area.projectId); }
    })().finally(() => { if (this.redrafts.get(key)?.work === work) this.redrafts.delete(key); });
    this.redrafts.set(key, { hash: digest(action), work }); return work;
  }

  priorRedraft(actor: Actor, area: CanvasTaskArea, action: CanvasVisualAction): CanvasVisualActionReceipt | undefined {
    const prior = this.service.store.get<{ hash: string; receipt: CanvasVisualActionReceipt }>('brief_anchor_redraft', canonicalJson([area.areaId, actor.kind === 'user' ? actor.principalId : '', action.clientRequestId]));
    if (prior && prior.hash !== digest(action)) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.');
    return prior?.receipt;
  }

  private settle(projectId: string): void {
    const cache = this.service.store.get<SeedCache>('brief_anchor_seed', projectId);
    if (cache?.status !== 'running' || !cache.runId) return;
    const run = this.service.store.get<RunRecord>('run', cache.runId)?.run;
    if (!run || ['interrupted', 'recovery_required'].includes(run.phase)) {
      cache.status = 'failed'; this.service.store.put('brief_anchor_seed', projectId, cache); return;
    }
    if (run.phase !== 'terminal') return;
    const publications = this.publications(projectId);
    cache.artifactRefs = (run.deliverableRefs ?? []).filter(ref => publications.some(p => p.artifactId === ref.artifactId && cache.anchorIds.includes(p.anchorId)));
    cache.status = run.outcome === 'succeeded' && cache.anchorIds.every(anchorId => publications.some(p => p.anchorId === anchorId && cache.artifactRefs.some(ref => ref.artifactId === p.artifactId))) ? 'succeeded' : 'failed';
    this.service.store.put('brief_anchor_seed', projectId, cache);
  }

  private publications(projectId: string): Array<AnchorPublicationRecord & ArtifactRef> {
    return this.service.artifacts.list(projectId).filter(artifact => artifact.mediaType === ANCHOR_MEDIA_TYPE && artifact.availability === 'available').flatMap(artifact => {
      const publication = this.service.store.get<AnchorPublicationRecord>('anchor_publication', canonicalJson([projectId, artifact.artifactId]));
      return publication ? [{ ...publication, artifactId: artifact.artifactId, version: artifact.version }] : [];
    });
  }

  private async seed(actor: Actor, original: CanvasTaskArea, force: boolean, clientRequestId = id()): Promise<CanvasVisualActionReceipt | undefined> {
    const workspace = this.service.options.projectWorkspace;
    if (!workspace || actor.kind !== 'user') return;
    if ((!this.runtime?.createBackground || !this.runtime?.submitBackground)) fail(503, 'brief_runtime_unavailable', 'capability', 'Brief drafting requires the configured conversation runtime.');
    this.service.project(actor, original.projectId);
    await workspace.prepare(original.projectId);
    const result = await workspace.sandbox.exec(original.projectId, [SANDBOX_NODE, '-e', SPEC_SCRIPT], { timeoutMs: 30_000 });
    if (result.exitCode !== 0 || result.timedOut) throw new Error('Brief inspection failed.');
    const specs = JSON.parse(result.stdout.toString('utf8')) as BriefSpec[];
    // Openspec briefs stay a supplement; real inputs come first. Unchanged inputs keep the old fingerprint.
    const fromInputs = await this.extractedInputs(this.service.store.require<CanvasTaskArea>('canvas_task_area', original.areaId));
    const requirements = [...fromInputs, ...briefRequirements(specs)], fingerprint = fromInputs.length ? digest({ specs, inputs: fromInputs.map(r => r.anchorId) }) : digest(specs);
    this.settle(original.projectId);
    const cache = this.service.store.get<SeedCache>('brief_anchor_seed', original.projectId);
    if (cache?.status === 'running' && cache.runId) {
      const run = this.service.store.require<RunRecord>('run', cache.runId).run;
      return { area: this.service.store.require<CanvasTaskArea>('canvas_task_area', original.areaId), receipt: { runId: run.runId, conversationId: run.conversationId, phase: run.phase, outcome: run.outcome, acceptedAt: run.acceptedAt, revision: run.revision, eventCursor: run.eventCursor } };
    }
    if (!force && cache?.fingerprint === fingerprint) return;
    const publications = this.publications(original.projectId);
    const missing = requirements.filter(requirement => !publications.some(p => p.anchorId === requirement.anchorId && (!force || p.authorsKind.includes('human'))));
    if (!missing.length) {
      this.service.store.put('brief_anchor_seed', original.projectId, { fingerprint, status: 'empty', anchorIds: [], artifactRefs: [], at: now() } satisfies SeedCache);
      return;
    }
    if (missing.length > 128) fail(409, 'brief_anchor_limit', 'validation', 'The brief exceeds the 128-anchor delivery limit.');
    const area = this.service.store.require<CanvasTaskArea>('canvas_task_area', original.areaId);
    if (area.runRefs.length >= 1000) fail(409, 'brief_anchor_area_limit', 'conflict', 'The task area has no room for a brief drafting run.');
    const source = this.service.artifacts.createManaged(area.projectId, undefined, 'brief-requirements.json', canonicalJson({ requirements: missing.map(requirement => {
      const parent = publications.filter(p => p.anchorId === requirement.anchorId).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
      return { ...requirement, parentAnchorRef: parent ? { artifactId: parent.artifactId, version: parent.version } : null };
    }) }), 'json', 'application/json', [], actor.principalId);
    const conversation = await this.runtime.createBackground(actor, area.projectId, { title: area.title, runtime: 'durable-1' }, { areaId: area.areaId, purpose: 'brief_anchors' });
    if (briefAnchorBatchEnabled(this.fixture?.briefAnchorBatch)) freezeBriefAnchorCandidate(this.service, { principalId: actor.principalId, projectId: area.projectId, areaId: area.areaId, boardId: area.boardId, conversationId: conversation.conversationId, clientRequestId, source });
    const intent = `${BRIEF_ANCHOR_SEED}\nDraft one anchor per requirement in the attached brief-requirements.json (from the user's intents, uploaded briefs and specs). These are proposals awaiting human confirmation.\n${anchorDraftGuidance(source)}\nUse aimo_create_visual(format='anchor') with the completed entity JSON, then aimo_complete with every returned artifactRef and its returned evidence. Declare deliverable: cards and expected: ${missing.length}.`;
    const receipt = await this.runtime.submitBackground(actor, conversation.conversationId, { clientRequestId, intent, boardId: area.boardId, expectedBoardRevision: this.service.board(actor, area.boardId).revision, inputArtifactRefs: [source], selectionRefs: [], annotations: [] });
    return this.service.store.transaction(() => {
      const current = this.service.store.require<CanvasTaskArea>('canvas_task_area', original.areaId);
      const next = { ...current, revision: current.revision + 1, runRefs: [...new Set([...current.runRefs, receipt.runId])], updatedAt: now() };
      this.service.store.put('canvas_task_area', area.areaId, next);
      this.service.store.put('brief_anchor_seed', area.projectId, { fingerprint, status: 'running', runId: receipt.runId, anchorIds: missing.map(r => r.anchorId), artifactRefs: [], at: now() } satisfies SeedCache);
      this.watch(next);
      return { area: this.service.store.require<CanvasTaskArea>('canvas_task_area', next.areaId), receipt };
    });
  }
}

/** Explicit class names are selectors, not a guessed mapping from ordinary nouns. */
export function ifcConstraintTarget(text: string): BriefRequirement['target'] {
  const name = /(?:所有\s*|\ball\s+)(Ifc[A-Za-z]+)(?=\b|[\s都均应须])/iu.exec(text)?.[1];
  return name && isIfcClass(name) ? { type: 'rhino.objects', query: { userStrings: { 'IFC.Class': name } } } : undefined;
}
