// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { actionErrorCopy } from './error-copy.js';
import { moduleSourceText } from './module-source.text.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { Artifact, DesignModuleVersion, DownloadTicket } from '@aimo/contracts/web';
import { ApiFailure, safeTicketUrl } from '../api.js';
import { loadSourceEditor } from '../source-editor-loader.js';
import type { SourceEditorAccess } from '../source-editor.js';
import type { DesignCanvasController } from './controller.js';
import { downloadExactSource } from './code-source.js';
import { nativeEditorHandoff } from './code-source-model.js';

export function ModuleSource({ controller, version }: { controller: DesignCanvasController; version: DesignModuleVersion }) {
  const files = version.manifest.kind === 'gh_definition' ? [] : version.manifest.files.filter(file => /\.(?:cs|py|tsx?|jsx?|json|md|txt|xml|ya?ml)$/i.test(file.path));
  const [path, setPath] = useState(files[0]?.path ?? ''), [status, setStatus] = useState('');
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const file = files.find(file => file.path === path); if (!file || !host.current) return;
    const abort = new AbortController(); let editor: SourceEditorAccess | undefined;
    setStatus(moduleSourceText.reading);
    void (async () => {
      const artifact = await controller.api.request<Artifact>('getArtifact', { params: { id: file.artifactRef.artifactId }, query: { version: file.artifactRef.version }, signal: abort.signal });
      if (artifact.projectId !== version.projectId || artifact.availability !== 'available' || artifact.size > 262144) throw new Error(moduleSourceText.unavailable);
      const ticket = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' }, signal: abort.signal });
      const response = await fetch(safeTicketUrl(ticket.downloadUrl), { credentials: 'same-origin', signal: abort.signal });
      if (!response.ok) throw new Error(moduleSourceText.downloadFailed);
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > 262144) throw new Error(moduleSourceText.tooLarge);
      const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (value.includes('\0')) throw new Error(moduleSourceText.notUtf8);
      if (abort.signal.aborted || !host.current) return;
      editor = await loadSourceEditor(host.current, { value, filename: file.path, readOnly: true });
      if (abort.signal.aborted) { editor.dispose(); return; }
      setStatus(moduleSourceText.readOnly(version.version, artifact.version));
    })().catch(error => { if (!abort.signal.aborted) setStatus(error instanceof ApiFailure ? actionErrorCopy(error).line : error instanceof Error ? error.message : moduleSourceText.readFailed); });
    return () => { abort.abort(); editor?.dispose(); };
  }, [controller, version.moduleId, version.version, path]);
  if (!files.length) return h('p', {}, version.manifest.kind === 'gh_definition' ? moduleSourceText.noGhSource(nativeEditorHandoff({ moduleKind: 'gh_definition', filename: '' }).explanation) : moduleSourceText.noSource);
  const current = files.find(file => file.path === path), handoff = nativeEditorHandoff({ moduleKind: version.manifest.kind, filename: path });
  return h('section', { className: 'design-module-source', 'aria-label': moduleSourceText.moduleSource },
    h('label', {}, moduleSourceText.sourceFile, h('select', { 'aria-label': moduleSourceText.sourceFile, value: path, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setPath(event.target.value) }, ...files.map(file => h('option', { key: file.path, value: file.path }, file.path)))),
    h('p', { role: 'status' }, status),
    h('div', { ref: host, className: 'design-source-editor', style: { height: 300, minWidth: 0 }, 'aria-label': moduleSourceText.sourceArea }),
    h('section', { className: 'code-source-native', 'aria-label': moduleSourceText.nativeHandoff },
      h('p', {}, moduleSourceText.pinnedVersion(handoff.explanation)),
      current && h('button', { type: 'button', onClick: () => { void downloadExactSource(controller, current.artifactRef, current.path.split('/').at(-1) ?? current.path).catch(error => setStatus(error instanceof ApiFailure ? actionErrorCopy(error).line : error instanceof Error ? error.message : moduleSourceText.downloadIncomplete)); } }, handoff.label)),
  );
}
