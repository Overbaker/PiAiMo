// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

export const STORYBOARD_PATH = 'design/storyboard.md';
export type StoryboardRef = { kind: 'requirement' | 'direction' | 'decision' | 'artifact' | 'criterion'; projectId: string; id: string; version: string };
export type StoryboardChapter = { chapterId: string; caption: string; status: 'draft' | 'confirmed'; refs: StoryboardRef[] };
export type StoryboardIssue = { code: string; message: string; chapterId?: string };
export type StoryboardDocument = { projectId: string; sourceDigest: string | null; chapters: StoryboardChapter[]; issues: StoryboardIssue[]; available: boolean };

export function storyboardDigest(source: string): string { return 'sha256:' + createHash('sha256').update(source).digest('hex'); }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
const kinds = new Set(['requirement', 'direction', 'decision', 'artifact', 'criterion']);

/** The narrative source has no adoption, verdict or independently authored decision fields. */
export function parseStoryboard(projectId: string, source: string | null): StoryboardDocument {
  const result: StoryboardDocument = { projectId, sourceDigest: source === null ? null : storyboardDigest(source), chapters: [], issues: [], available: source !== null };
  const invalid = (code: string, message: string) => { result.issues.push({ code, message }); return result; };
  if (source === null) return invalid('storyboard_missing', 'Design narrative has not been recorded.');
  if (Buffer.byteLength(source) > 1024 * 1024) return invalid('storyboard_too_large', 'Design narrative exceeds the 1 MiB limit.');
  const blocks = [...source.matchAll(/^```aimo-storyboard\s*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
  if (blocks.length !== 1) return invalid('storyboard_block_invalid', 'Exactly one aimo-storyboard reference block is required.');
  let data: unknown;
  try { data = JSON.parse(blocks[0]![1]!); } catch { return invalid('storyboard_json_invalid', 'The narrative reference block is not valid JSON.'); }
  if (!object(data) || !keys(data, ['schemaVersion', 'projectId', 'chapters']) || data.schemaVersion !== 1 || !Array.isArray(data.chapters) || data.chapters.length > 500) return invalid('storyboard_schema_invalid', 'Unsupported narrative definition.');
  if (data.projectId !== projectId) return invalid('storyboard_project_mismatch', 'Narrative references belong to a different project.');
  const ids = new Set<string>();
  for (const chapter of data.chapters) {
    if (!object(chapter) || !keys(chapter, ['chapterId', 'caption', 'status', 'refs']) || !text(chapter.chapterId) || chapter.chapterId.length > 256 || typeof chapter.caption !== 'string' || chapter.caption.length > 10000 || !['draft', 'confirmed'].includes(String(chapter.status)) || !Array.isArray(chapter.refs) || chapter.refs.length > 200) return invalid('storyboard_chapter_invalid', 'A chapter has invalid fields.');
    if (ids.has(chapter.chapterId)) return invalid('storyboard_duplicate_identity', 'Chapter identities must be unique.');
    ids.add(chapter.chapterId);
    for (const ref of chapter.refs) {
      if (!object(ref) || !keys(ref, ['kind', 'projectId', 'id', 'version']) || !kinds.has(String(ref.kind)) || !text(ref.id) || !text(ref.version) || ref.id.length > 1024 || ref.version.length > 1024) return invalid('storyboard_ref_invalid', 'Each reference requires a typed identity and exact version.');
      if (ref.projectId !== projectId) return invalid('storyboard_project_mismatch', 'Narrative references belong to a different project.');
    }
  }
  result.chapters = data.chapters as StoryboardChapter[];
  return result;
}

/** Supplied by authorized immutable source readers, never by narrative JSON itself. */
export type StoryboardResolvedSource = { ref: StoryboardRef; title: string; text?: string; confirmedDecision?: boolean; rationale?: string; evidenceRefs?: string[] };
export type StoryboardCurrentCriterion = { criterionId: string; definitionDigest: string; verdict: 'satisfied' | 'violated' | 'unknown' | 'stale'; reasonCode: string; evidenceRefs: string[] };
export type StoryboardReferenceProjection = { ref: StoryboardRef; historical?: StoryboardResolvedSource; current?: StoryboardCurrentCriterion; changed?: boolean; issue?: StoryboardIssue };
export type StoryboardChapterProjection = StoryboardChapter & { references: StoryboardReferenceProjection[]; issues: StoryboardIssue[]; decisionRationale?: string };
export type StoryboardProjection = Omit<StoryboardDocument, 'chapters'> & { chapters: StoryboardChapterProjection[] };

/** Caller authorizes the project before invoking; resolver must authorize each source, including its version. */
export async function projectStoryboard(document: StoryboardDocument, resolve: (ref: StoryboardRef) => Promise<StoryboardResolvedSource | undefined>, currentCriteria: ReadonlyMap<string, StoryboardCurrentCriterion>): Promise<StoryboardProjection> {
  const chapters: StoryboardChapterProjection[] = [];
  for (const chapter of document.chapters) {
    const issues: StoryboardIssue[] = [];
    const references: StoryboardReferenceProjection[] = [];
    let decisionRationale: string | undefined;
    for (const ref of chapter.refs) {
      const entry: StoryboardReferenceProjection = { ref };
      // Defence in depth for callers constructing documents without the parser.
      if (ref.projectId !== document.projectId) {
        entry.issue = { code: 'source_unavailable', message: 'The referenced source is unavailable.', chapterId: chapter.chapterId };
      } else {
        let resolved: StoryboardResolvedSource | undefined;
        try { resolved = await resolve(ref); } catch { /* Unavailable includes unauthorized: do not leak existence or content. */ }
        if (!resolved || resolved.ref.projectId !== ref.projectId || resolved.ref.kind !== ref.kind || resolved.ref.id !== ref.id || resolved.ref.version !== ref.version) {
          entry.issue = { code: 'source_unavailable', message: 'The exact referenced source version is unavailable.', chapterId: chapter.chapterId };
        } else {
          entry.historical = resolved;
          if (ref.kind === 'decision' && resolved.confirmedDecision && resolved.rationale?.trim()) decisionRationale = [decisionRationale, resolved.rationale].filter(Boolean).join('\n');
        }
        if (ref.kind === 'criterion') {
          entry.current = currentCriteria.get(ref.id);
          entry.changed = entry.current ? entry.current.definitionDigest !== ref.version : undefined;
          if (!entry.current) issues.push({ code: 'current_criterion_unavailable', message: 'Current verification is unavailable for this criterion.', chapterId: chapter.chapterId });
        }
      }
      if (entry.issue) issues.push(entry.issue);
      references.push(entry);
    }
    if (!decisionRationale) issues.push({ code: 'decision_not_recorded', message: 'No confirmed decision rationale is recorded.', chapterId: chapter.chapterId });
    chapters.push({ ...chapter, references, issues, ...(decisionRationale ? { decisionRationale } : {}) });
  }
  return { ...document, chapters };
}

export type StoryboardDraftEdit = { chapterId: string; caption: string; status: 'draft' | 'confirmed' };
export type StoryboardSaveIntent = { status: 'ready'; path: typeof STORYBOARD_PATH; expectedSourceDigest: string; content: string } | { status: 'conflict'; currentSourceDigest: string | null; draft: StoryboardDraftEdit[] } | { status: 'invalid'; issues: StoryboardIssue[]; draft: StoryboardDraftEdit[] };

/** Preflight only. The existing authorized file-writing run MUST compare the digest again at write time. */
export function prepareStoryboardSave(projectId: string, currentSource: string | null, expectedSourceDigest: string | null, draft: StoryboardDraftEdit[]): StoryboardSaveIntent {
  const document = parseStoryboard(projectId, currentSource);
  if (document.sourceDigest !== expectedSourceDigest) return { status: 'conflict', currentSourceDigest: document.sourceDigest, draft };
  if (document.issues.length || currentSource === null) return { status: 'invalid', issues: document.issues, draft };
  const byId = new Map(document.chapters.map(chapter => [chapter.chapterId, chapter]));
  if (draft.length !== byId.size || new Set(draft.map(chapter => chapter.chapterId)).size !== byId.size || draft.some(chapter => !byId.has(chapter.chapterId))) return { status: 'invalid', issues: [{ code: 'storyboard_edit_invalid', message: 'Narrative edits may reorder existing chapters and change captions or confirmation only.' }], draft };
  const chapters = draft.map(edit => ({ ...byId.get(edit.chapterId)!, caption: edit.caption, status: edit.status }));
  const block = '```aimo-storyboard\n' + JSON.stringify({ schemaVersion: 1, projectId, chapters }, null, 2) + '\n```';
  const content = currentSource.replace(/^```aimo-storyboard\s*\r?\n[\s\S]*?^```[ \t]*\r?$/m, () => block);
  const check = parseStoryboard(projectId, content);
  if (check.issues.length) return { status: 'invalid', issues: check.issues, draft };
  return { status: 'ready', path: STORYBOARD_PATH, expectedSourceDigest: document.sourceDigest!, content };
}

/** Generation never confirms a chapter, creates adoption, or evaluates a condition. */
export function createStoryboardDraft(projectId: string, chapters: Omit<StoryboardChapter, 'status'>[]): string {
  const source = '# Design story\n\n```aimo-storyboard\n' + JSON.stringify({ schemaVersion: 1, projectId, chapters: chapters.map(chapter => ({ ...chapter, status: 'draft' })) }, null, 2) + '\n```\n';
  const parsed = parseStoryboard(projectId, source);
  if (parsed.issues.length) throw new Error(parsed.issues[0]!.message);
  return source;
}
