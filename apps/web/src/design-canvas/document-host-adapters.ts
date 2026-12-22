// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { documentHostAdaptersText } from './document-host-adapters.text.js';
import type { TargetAddress } from '@aimo/contracts/web';
import { targetMetadata } from '../target-presentation.js';

type TargetKind = NonNullable<ReturnType<typeof targetMetadata>>['targetKind'];
export interface DocumentHostPresentation {
  targetKind: TargetKind;
  shortLabel: string;
  suffix: '.3dm' | '.gh';
  inputPattern: RegExp;
  create: { name: string; version: string; scope: 'Host' | 'RhinoDocument' | 'GhDocument' };
  open: string;
  /** host-integration 9.4: one save operation with an optional Path; `legacy` is the pre-9.4 save-as an older plugin still advertises. */
  saveAs: { name: string; version: string; legacy: { name: string; version: string } };
  snapshot?: string;
  close?: string;
  closeRequiresAlternateDocument: boolean;
  nativeCloseHelp: string;
}

const adapters: ReadonlyMap<string, DocumentHostPresentation> = new Map([
  ['Rhino', { targetKind: 'Rhino', shortLabel: documentHostAdaptersText.rhino, suffix: '.3dm', inputPattern: /\.3dm$/i, create: { name: 'new_document', version: '1.0.0', scope: 'RhinoDocument' }, open: 'open_document', saveAs: { name: 'save_document', version: '1.1.0', legacy: { name: 'save_document_as', version: '1.0.0' } }, snapshot: 'export_snapshot', closeRequiresAlternateDocument: false, nativeCloseHelp: documentHostAdaptersText.rhinoCloseHelp }],
  ['Grasshopper', { targetKind: 'Grasshopper', shortLabel: documentHostAdaptersText.gh, suffix: '.gh', inputPattern: /\.(?:gh|ghx)$/i, create: { name: 'gh_create_document', version: '1.1.0', scope: 'Host' }, open: 'gh_open_document', saveAs: { name: 'gh_save_document', version: '1.1.0', legacy: { name: 'gh_save_document_as', version: '1.0.0' } }, snapshot: 'gh_export_snapshot', close: 'gh_close_document', closeRequiresAlternateDocument: true, nativeCloseHelp: documentHostAdaptersText.ghCloseHelp }],
]);

/** Presentation adapters keep host-specific labels and lifecycle names outside the canvas/task state machine. */
export function documentHostPresentation(target: TargetAddress): DocumentHostPresentation | undefined {
  return adapters.get(targetMetadata(target)?.targetKind ?? '');
}
