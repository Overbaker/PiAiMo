// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { actionErrorCopy } from './error-copy.js';
import { codeSourceText } from './code-source.text.js';
import type { Artifact, ArtifactRef, DownloadTicket } from '@aimo/contracts/web';
import { ApiFailure, safeTicketUrl } from '../api.js';
import { button, element, showDialog } from '../dom.js';
import { loadSourceEditor } from '../source-editor-loader.js';
import type { SourceEditorAccess } from '../source-editor.js';
import { canSaveSource, decodeSource, MAX_SOURCE_BYTES, nativeEditorHandoff, type SourceEditPhase } from './code-source-model.js';
import type { DesignCanvasController } from './controller.js';

async function ticketUrl(controller: DesignCanvasController, ref: ArtifactRef, purpose: 'preview' | 'download', signal?: AbortSignal): Promise<string> {
  const ticket = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: ref.artifactId }, body: { version: ref.version, purpose }, signal });
  return safeTicketUrl(ticket.downloadUrl);
}
/** Hands the exact immutable version over as a file for a native editor. */
export async function downloadExactSource(controller: DesignCanvasController, ref: ArtifactRef, name: string): Promise<void> {
  const link = element('a'); link.href = await ticketUrl(controller, ref, 'download'); link.download = name; link.rel = 'noopener';
  document.body.append(link); link.click(); link.remove();
}
export async function readSource(controller: DesignCanvasController, ref: ArtifactRef, signal?: AbortSignal): Promise<string> {
  const response = await fetch(await ticketUrl(controller, ref, 'preview', signal), { credentials: 'same-origin', signal });
  if (!response.ok) throw new Error(codeSourceText.downloadFailed);
  return decodeSource(await response.arrayBuffer());
}

/**
 * Monaco source view for one exact code version, loaded only when opened. It starts read-only; an
 * explicit Edit allows the necessary change, and saving stores a new version without running anything.
 * Engineering, debugging and running stay with the native editor this view hands over to.
 */
export function openCodeSource(controller: DesignCanvasController, artifact: Artifact): HTMLDialogElement {
  const abort = new AbortController();
  let editor: SourceEditorAccess | undefined, phase: SourceEditPhase = 'viewing', original = '', draft = '';
  const dialog = showDialog(codeSourceText.title(artifact.name), (content, close) => {
    content.classList.add('code-source-dialog');
    const status = element('p', 'muted', codeSourceText.reading); status.setAttribute('role', 'status');
    const host = element('div', 'source-editor-host'); host.style.height = '360px'; host.style.minWidth = '0'; host.setAttribute('aria-label', codeSourceText.sourceArea);
    const error = element('p', 'form-error'); error.setAttribute('role', 'alert');
    const edit = button(codeSourceText.edit, () => { if (!editor) return; phase = 'editing'; editor.setReadOnly(false); status.textContent = codeSourceText.editing(artifact.version); sync(); }, 'button subtle');
    const discard = button(codeSourceText.discard, () => { if (!editor) return; editor.replace(original); draft = original; editor.setReadOnly(true); phase = 'viewing'; status.textContent = codeSourceText.readOnly(artifact.version); sync(); }, 'button subtle');
    const save = button(codeSourceText.saveVersion, () => { void (async () => {
      if (!canSaveSource(phase, original, draft)) return;
      phase = 'saving'; sync(); error.textContent = '';
      try {
        const saved = await controller.saveSourceVersion(artifact, draft);
        await controller.flush();
        status.textContent = codeSourceText.saved(saved.version);
        close();
      } catch (failure) { phase = 'editing'; error.textContent = failure instanceof ApiFailure ? actionErrorCopy(failure).line : failure instanceof Error ? failure.message : codeSourceText.saveFailed; sync(); }
    })(); }, 'button primary');
    const sync = () => {
      edit.hidden = phase !== 'viewing'; edit.disabled = !editor;
      discard.hidden = save.hidden = phase === 'viewing';
      discard.disabled = phase === 'saving'; save.disabled = !canSaveSource(phase, original, draft);
      save.textContent = phase === 'saving' ? codeSourceText.saving : codeSourceText.saveVersion;
    };
    const actions = element('div', 'dialog-actions'); actions.append(edit, discard, save);
    const handoff = nativeEditorHandoff({ filename: artifact.name });
    const native = element('section', 'code-source-native'); native.setAttribute('aria-label', codeSourceText.nativeHandoff);
    native.append(element('strong', '', codeSourceText.nativeEditor), element('p', 'muted', handoff.explanation), button(handoff.label, () => { void downloadExactSource(controller, artifact, artifact.name).catch(failure => controller.report(failure)); }, 'button subtle'));
    content.append(element('p', 'artifact-metadata', codeSourceText.metadata(artifact.name, artifact.version, artifact.contentHash)), status, host, error, actions, native);
    sync();
    if (artifact.size > MAX_SOURCE_BYTES) { status.textContent = codeSourceText.sourceTooLarge; return; }
    void (async () => {
      const value = await readSource(controller, artifact, abort.signal);
      if (abort.signal.aborted) return;
      const loaded = await loadSourceEditor(host, { value, filename: artifact.name, readOnly: true, changed: next => { draft = next; sync(); } });
      if (abort.signal.aborted) { loaded.dispose(); return; }
      editor = loaded; original = draft = value; status.textContent = codeSourceText.readOnly(artifact.version); sync();
    })().catch(failure => { if (!abort.signal.aborted) status.textContent = failure instanceof ApiFailure ? actionErrorCopy(failure).line : failure instanceof Error ? failure.message : codeSourceText.readFailed; });
  });
  // Closing releases the Monaco editor and model; an unsaved edit is discarded, never saved or run.
  dialog.addEventListener('close', () => { abort.abort(); editor?.dispose(); editor = undefined; }, { once: true });
  return dialog;
}
