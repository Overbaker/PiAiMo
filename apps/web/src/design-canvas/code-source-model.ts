// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { codeSourceModelText } from './code-source-model.text.js';
import type { Artifact, ArtifactRef, CanvasTaskArea, DesignModuleVersion } from '@aimo/contracts/web';

/** Text shown in the browser editor stays bounded; larger or binary sources belong to the native editor. */
export const MAX_SOURCE_BYTES = 262144;

export function decodeSource(bytes: ArrayBuffer): string {
  if (bytes.byteLength > MAX_SOURCE_BYTES) throw new Error(codeSourceModelText.sourceTooLarge);
  const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (value.includes('\0')) throw new Error(codeSourceModelText.notUtf8);
  return value;
}

export type SourceEditPhase = 'viewing' | 'editing' | 'saving';
/** Saving is only offered for an explicit edit that changed the text; nothing here ever runs code. */
export function canSaveSource(phase: SourceEditPhase, original: string, draft: string): boolean {
  return phase === 'editing' && draft !== original && new TextEncoder().encode(draft).byteLength <= MAX_SOURCE_BYTES;
}

/**
 * Cards showing the exact edited version move to the new version; other cards, and cards pinned to other
 * versions, are left alone. Placement ids, positions and sizes are kept.
 */
export function replaceArtifactVersion(area: CanvasTaskArea, from: ArtifactRef, to: ArtifactRef): CanvasTaskArea {
  return { ...area, placements: area.placements.map(placement => placement.resourceRef.kind === 'artifact' && placement.resourceRef.resourceId === from.artifactId && placement.resourceRef.version === from.version
    ? { ...placement, resourceRef: { ...placement.resourceRef, resourceId: to.artifactId, version: to.version } }
    : placement) };
}
export const showsArtifactVersion = (area: CanvasTaskArea | undefined, ref: ArtifactRef): boolean => !!area?.placements.some(placement => placement.resourceRef.kind === 'artifact' && placement.resourceRef.resourceId === ref.artifactId && placement.resourceRef.version === ref.version);

export interface NativeEditorHandoff {
  /** `exact_open`: the module's host opens the pinned bytes (GH). `local_file`: no host opens this file; the exact version is handed over as a file. */
  kind: 'exact_open' | 'local_file';
  label: string;
  explanation: string;
}
/** Which native editor handoff the source view offers for a file; the browser editor never becomes an IDE. */
export function nativeEditorHandoff(source: { moduleKind?: DesignModuleVersion['manifest']['kind']; filename: string }): NativeEditorHandoff {
  const back = source.moduleKind ? codeSourceModelText.moduleEditReturn : codeSourceModelText.fileEditReturn;
  if (source.moduleKind === 'gh_definition') return { kind: 'exact_open', label: codeSourceModelText.exactOpen, explanation: codeSourceModelText.ghHandoff };
  const host = /\.py$/i.test(source.filename) ? codeSourceModelText.pythonEditor : /\.cs$/i.test(source.filename) ? codeSourceModelText.csharpEditor : codeSourceModelText.localEditor;
  return { kind: 'local_file', label: codeSourceModelText.downloadToEditor, explanation: codeSourceModelText.fileHandoff(host, back) };
}

/** Name for the saved version: the same file name, so lineage (parentRefs) rather than renaming tells versions apart. */
export const sourceVersionFile = (artifact: Pick<Artifact, 'name' | 'mediaType'>, draft: string): File => new File([draft], artifact.name, { type: artifact.mediaType || 'text/plain' });
