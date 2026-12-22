// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useEffect, useState } from 'react';
import type { Artifact, ArtifactRef } from '@aimo/contracts/web';
import { CanvasAuthorChip } from './conversation-controls.js';
import { humanArtifactTitle } from './conversation-inputs.js';
import { rootText } from './root.text.js';
import { rowsText } from './rows.text.js';

export type StageStripData = {
  title: string;
  verification?: { summary: string; open(): void };
  kind?: string;
  kindText?: string;
  details?: string[];
  author?: 'human' | 'agent';
  collapseSuggestion?: boolean;
  adopted?: Artifact[];
  previewUrl?: (ref: ArtifactRef) => Promise<string>;
  decisions?: string[];
  openLabel?: string;
  open?: () => void;
  wrap?: () => void;
};

/** A missing or non-image preview retains the real result name; it never becomes a made-up cover. */
function AdoptedThumbnail({ artifact, previewUrl }: { artifact: Artifact; previewUrl?: StageStripData['previewUrl'] }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let current = true;
    setUrl(undefined);
    if (previewUrl && artifact.mediaType.startsWith('image/') && artifact.availability === 'available') {
      void previewUrl({ artifactId: artifact.artifactId, version: artifact.version }).then(value => { if (current) setUrl(value); }).catch(() => {});
    }
    return () => { current = false; };
  }, [artifact.artifactId, artifact.version, artifact.mediaType, artifact.availability, previewUrl]);
  const name = humanArtifactTitle(artifact);
  return h('span', { className: 'stage-strip-thumbnail', title: name }, url
    ? h('img', { src: url, alt: name, onError: () => setUrl(undefined) })
    : h('span', {}, name));
}

/** Shared by zoomed-out stages, folded areas and the project presentation lens. */
export function StageStripCard({ data }: { data: StageStripData }) {
  return h('div', { className: 'stage-strip-card', 'data-author': data.author, role: 'group', 'aria-label': rootText.stageLabel(data.title, data.kindText), onClick: () => data.open?.() },
    h('button', { type: 'button', className: 'stage-strip-open', 'aria-label': data.openLabel ?? rootText.zoomInToViewTasks(data.title), onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.open?.(); } },
      h('strong', { className: 'stage-strip-goal' }, data.title),
      h('span', { className: 'stage-strip-count' }, data.kindText),
      ...(data.details ?? []).map((name, index) => h('span', { key: `${index}:${name}`, className: 'stage-strip-deliverable' }, name)),
      !!data.adopted?.length && h('span', { className: 'stage-strip-adopted', 'aria-label': rowsText.adoptedChain }, ...data.adopted.slice(0, 4).map(artifact => h(AdoptedThumbnail, { key: `${artifact.artifactId}@${artifact.version}`, artifact, previewUrl: data.previewUrl }))),
      !!data.decisions?.length && h('span', { className: 'stage-strip-decisions' }, ...data.decisions.map((label, index) => h('span', { key: index, className: 'stage-strip-decision' }, label)))),
    data.verification && h('button', { type: 'button', className: 'design-verification-badge nodrag', onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.verification?.open(); } }, data.verification.summary),
    data.author && h(CanvasAuthorChip, { author: data.author, pending: data.collapseSuggestion, ...(data.collapseSuggestion ? { label: rowsText.collapseSuggestion, onConfirm: data.open } : {}) }),
    data.wrap && h('button', { type: 'button', className: 'stage-strip-wrap nodrag', onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.wrap?.(); } }, rootText.wrapInContainer));
}
