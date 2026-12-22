// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { canvasNoteText } from './canvas-note.text.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { Artifact, ArtifactRef, CanvasTaskArea, DownloadTicket } from '@aimo/contracts/web';
import { safeTicketUrl } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { uploadArtifact } from './upload-reference.js';
import { retargetDraftReference } from './remove-reference.js';

/**
 * A note is an ordinary immutable project file (a small Markdown text artifact) placed as a card.
 * Its own media type tells the canvas to show and edit the text in place; the `text/` prefix keeps
 * it readable wherever text artifacts are read (a note used as a design input reaches the agent as
 * text). Editing saves a new artifact derived from the previous version and moves the card onto it,
 * so no new placement kind or contract is needed and every earlier version stays as it was.
 */
export const NOTE_MEDIA_TYPE = 'text/vnd.aimo.note+markdown';
export const NOTE_SIZE = { width: 260, height: 200 } as const;
const MAX_NOTE_CHARS = 20_000;

export const isNoteArtifact = (artifact: Pick<Artifact, 'mediaType'> | undefined): boolean => artifact?.mediaType === NOTE_MEDIA_TYPE;

/** The file name follows the note's first line, so the library lists notes by what they say. */
export function noteName(text: string): string {
  const first = text.split('\n').map(line => line.replace(/^#+\s*/, '').trim()).find(Boolean) ?? '';
  const title = [...first.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 24).join('').trim();
  return `${title || canvasNoteText.note}.md`;
}

export function normalizeNote(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\s+$/, '').slice(0, MAX_NOTE_CHARS);
}

/** Moves one card, and its input when it is one, onto a new note version; other cards showing the old version keep it. */
export function placeNoteVersion(area: CanvasTaskArea, placementId: string, to: ArtifactRef): CanvasTaskArea {
  return { ...area, placements: area.placements.map(placement => placement.placementId === placementId ? { ...placement, resourceRef: { kind: 'artifact' as const, resourceId: to.artifactId, version: to.version, pageId: 'page-1' } } : placement), ...(area.draft ? { draft: retargetDraftReference(area.draft, placementId, to, 'page-1') } : {}) };
}

const refKey = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;
/** Versions are immutable, so text read (or written) once is kept for the page's lifetime. */
const texts = new Map<string, string>();

export async function readNote(controller: DesignCanvasController, ref: ArtifactRef, signal?: AbortSignal): Promise<string> {
  const known = texts.get(refKey(ref)); if (known !== undefined) return known;
  const ticket = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: ref.artifactId }, body: { version: ref.version, purpose: 'preview' }, signal });
  const response = await fetch(safeTicketUrl(ticket.downloadUrl), { credentials: 'same-origin', signal });
  if (!response.ok) throw new Error(canvasNoteText.readFailed);
  const text = new TextDecoder().decode(await response.arrayBuffer());
  texts.set(refKey(ref), text); return text;
}

async function uploadNote(controller: DesignCanvasController, text: string, parent?: ArtifactRef): Promise<Artifact> {
  const body = normalizeNote(text);
  if (!body.trim()) throw new Error(canvasNoteText.empty);
  const saved = await uploadArtifact(controller.api, controller.state.projectId, new File([body], noteName(body), { type: NOTE_MEDIA_TYPE }), { kind: 'file', mediaType: NOTE_MEDIA_TYPE, parentRefs: parent ? [parent] : [] });
  texts.set(refKey(saved), body);
  controller.acceptArtifact(saved);
  return saved;
}

/** Saves a new note and places it at `position`; resolves with the new card's placement id. */
export async function createNote(controller: DesignCanvasController, areaId: string, text: string, position: { x: number; y: number }): Promise<string | undefined> {
  const saved = await uploadNote(controller, text);
  const placementId = crypto.randomUUID();
  await controller.edit(areaId, area => ({ ...area, placements: [...area.placements, { placementId, resourceRef: { kind: 'artifact', resourceId: saved.artifactId, version: saved.version, pageId: 'page-1' }, position: { x: Math.round(position.x), y: Math.round(position.y) }, width: NOTE_SIZE.width, height: NOTE_SIZE.height, collapsed: false, locked: false }] }));
  return placementId;
}

/** Saves edited text as a new version derived from the shown one and moves this card onto it. */
export async function saveNoteVersion(controller: DesignCanvasController, areaId: string, placementId: string, current: ArtifactRef, text: string): Promise<Artifact> {
  const saved = await uploadNote(controller, text, current);
  await controller.edit(areaId, area => placeNoteVersion(area, placementId, { artifactId: saved.artifactId, version: saved.version }));
  return saved;
}

/** The in-place text field shared by a new note and an edited one. ⌘/Ctrl+Enter saves, Esc cancels. */
function NoteEditor({ initial, label, save, cancel }: { initial: string; label: string; save(text: string): Promise<void>; cancel(): void }) {
  const [draft, setDraft] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const store = () => {
    if (busy) return;
    if (!draft.trim()) { setError(canvasNoteText.enterContent); return; }
    setBusy(true); setError('');
    void save(draft).catch(value => { setBusy(false); setError(value instanceof Error ? errorMessage(value) : canvasNoteText.saveFailed); });
  };
  // Double-clicking a word while writing selects it; it never opens the card view.
  return h('div', { className: 'canvas-note-editor nodrag nowheel nopan', onDoubleClick: (event: React.MouseEvent) => event.stopPropagation() },
    h('textarea', {
      ref: field, className: 'canvas-note-input', value: draft, 'aria-label': label, disabled: busy, maxLength: MAX_NOTE_CHARS, placeholder: canvasNoteText.placeholder,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value),
      onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); store(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) cancel(); }
      },
    }),
    error && h('small', { className: 'canvas-note-error', role: 'alert' }, error),
    h('div', { className: 'canvas-note-actions' },
      h('button', { type: 'button', className: 'canvas-note-btn', disabled: busy, onClick: cancel }, canvasNoteText.cancel),
      h('button', { type: 'button', className: 'canvas-note-btn is-primary', disabled: busy || !draft.trim(), onClick: store }, busy ? canvasNoteText.saving : canvasNoteText.save)),
  );
}

/** The body of a placed note: its text, and in-place editing that saves a new version. */
export function NoteCardBody({ controller, areaId, placementId, artifact }: { controller: DesignCanvasController; areaId: string; placementId: string; artifact: Artifact }) {
  const ref = { artifactId: artifact.artifactId, version: artifact.version };
  const [text, setText] = useState<string>(), [failed, setFailed] = useState(false), [editing, setEditing] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    readNote(controller, ref, abort.signal).then(setText, () => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [artifact.artifactId, artifact.version]);
  if (editing && text !== undefined) return h(NoteEditor, { initial: text, label: canvasNoteText.editNote, cancel: () => setEditing(false), save: async value => {
    if (normalizeNote(value) === text) { setEditing(false); return; }
    await saveNoteVersion(controller, areaId, placementId, ref, value);
  } });
  return h('div', { className: 'canvas-note', onDoubleClick: (event: React.MouseEvent) => { event.stopPropagation(); if (text !== undefined) setEditing(true); } },
    // The first line is the note's title (and its file name), shown as such.
    h('p', { className: 'canvas-note-text', 'aria-label': canvasNoteText.content }, text === undefined ? (failed ? canvasNoteText.readFailed : canvasNoteText.reading) : (([title, ...rest]) => [h('strong', { key: 'title', className: 'canvas-note-title' }, title), rest.join('\n')])(text.split('\n'))),
    h('button', { type: 'button', className: 'canvas-note-btn canvas-note-edit nodrag', disabled: text === undefined, onClick: (event: React.MouseEvent) => { event.stopPropagation(); setEditing(true); } }, canvasNoteText.edit),
  );
}

export type NoteDraftNode = Node<{ save(text: string): Promise<void>; cancel(): void }, 'note-draft'>;

/** A note being written before its first save; nothing is stored until Save. */
export function NoteDraftCard({ data }: NodeProps<NoteDraftNode>) {
  return h('article', { className: 'design-resource-card kind-note is-draft', 'aria-label': canvasNoteText.newNote },
    h('header', {}, h('span', { className: 'design-kind is-note' }, canvasNoteText.note), h('strong', { className: 'card-title' }, canvasNoteText.newNote)),
    h('div', { className: 'design-card-body' }, h(NoteEditor, { initial: '', label: canvasNoteText.content, save: data.save, cancel: data.cancel })));
}

export function noteDraftNode(position: { x: number; y: number }, save: (text: string) => Promise<void>, cancel: () => void): NoteDraftNode {
  return { id: 'note-draft', type: 'note-draft', position, width: NOTE_SIZE.width, height: NOTE_SIZE.height, measured: { ...NOTE_SIZE }, style: { ...NOTE_SIZE }, selectable: false, draggable: false, connectable: false, deletable: false, focusable: false, data: { save, cancel } };
}
