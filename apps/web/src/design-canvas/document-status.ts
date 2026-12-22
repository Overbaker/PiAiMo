// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { documentStatusText } from './document-status.text.js';
import { createElement as h, useEffect, useState } from 'react';
import type { DesignDocumentStatus, DesignDocumentVersion, DesignDocumentVersionPage, DesignLiveDocumentIdentity, DesignResource } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { Icon } from '../ui/icon.js';
import type { SymbolName } from '../ui/material-symbols.js';

type DocumentTone = 'success' | 'warning' | 'neutral' | 'primary' | 'error';
export const documentStatuses = {
  synced: { icon: 'check_circle', tone: 'success', label: documentStatusText.synced },
  modified: { icon: 'fiber_manual_record', tone: 'warning', label: documentStatusText.modified },
  untracked: { icon: 'draft', tone: 'neutral', label: documentStatusText.untracked },
  closed: { icon: 'link_off', tone: 'neutral', label: documentStatusText.closed },
  reattach_ready: { icon: 'sync', tone: 'primary', label: documentStatusText.reattachReady },
  offline: { icon: 'cloud_off', tone: 'error', label: documentStatusText.offline },
  unknown: { icon: 'help', tone: 'neutral', label: documentStatusText.unknown },
} as const satisfies Record<DesignDocumentStatus['state'], { icon: SymbolName; tone: DocumentTone; label: string }>;
export const documentTypeIcons = { Rhino: 'deployed_code', Grasshopper: 'account_tree' } as const satisfies Record<DesignLiveDocumentIdentity['targetKind'], SymbolName>;

export function DocumentBadge({ resource }: { resource: DesignResource }) {
  const document = resource.liveDocument ?? resource.documentStatus?.lastLiveDocument;
  if (!resource.documentStatus || !document) return null;
  const status = documentStatuses[resource.documentStatus.state], kind = document.targetKind;
  const path = resource.location && 'path' in resource.location ? resource.location.path : resource.title;
  return h('div', { className: 'document-badge', 'aria-label': documentStatusText.badgeLabel(kind, resource.title) },
    h(Icon, { name: documentTypeIcons[kind], label: kind }),
    h('span', { className: 'document-badge-name', title: path }, resource.title),
    h('span', { className: `document-status-chip is-${status.tone}` },
      h(Icon, { name: status.icon }), h('span', {}, status.label)));
}

const versionSources = {
  aimo: { icon: 'star_shine', label: documentStatusText.aimo },
  manual: { icon: 'edit', label: documentStatusText.manual },
  external: { icon: 'history', label: documentStatusText.external },
} as const satisfies Record<DesignDocumentVersion['source'], { icon: SymbolName; label: string }>;
const sizeText = (bytes: number) => bytes >= 1048576 ? documentStatusText.megabytes((bytes / 1048576).toFixed(1)) : documentStatusText.kilobytes(Math.max(1, Math.round(bytes / 1024)));

/** Metadata-only version history of a tracked document; the user judges from it whether the file changed. */
export function DocumentHistory({ controller, resourceId }: { controller: DesignCanvasController; resourceId: string }) {
  const [page, setPage] = useState<DesignDocumentVersionPage>(), [error, setError] = useState('');
  const load = (cursor?: string) => void controller.api.request<DesignDocumentVersionPage>('listDesignDocumentVersions', { params: { id: resourceId }, ...(cursor ? { query: { cursor } } : {}) })
    .then(next => setPage(previous => cursor && previous ? { ...next, versions: [...previous.versions, ...next.versions] } : next), () => setError(documentStatusText.historyFailed));
  useEffect(() => { load(); }, [resourceId]);
  const reveal = (runId: string) => {
    const area = controller.state.areas.find(value => value.placements.some(placement => placement.resourceRef.kind === 'task' && placement.resourceRef.resourceId === runId));
    if (area) controller.selectArea(area.areaId);
  };
  if (error) return h('p', { className: 'document-history', role: 'alert' }, error);
  if (!page) return h('p', { className: 'document-history', role: 'status' }, documentStatusText.loadingHistory);
  return h(DocumentVersionList, { page, onReveal: reveal, onMore: () => load(page.nextCursor) });
}

export function DocumentVersionList({ page, onReveal, onMore }: { page: DesignDocumentVersionPage; onReveal: (runId: string) => void; onMore: () => void }) {
  return h('section', { className: 'document-history', 'aria-label': documentStatusText.versionHistory },
    page.versions.length === 0 ? h('p', {}, documentStatusText.noHistory) : h('ol', {}, ...page.versions.map(version => {
      const source = versionSources[version.source];
      return h('li', { key: version.seq },
        h(Icon, { name: source.icon, label: source.label }),
        h('span', {}, documentStatusText.versionLine(new Date(version.mtime).toLocaleString(), sizeText(version.size), source.label, !!version.first)),
        version.runId && h('button', { type: 'button', className: 'card-mini-btn', onClick: () => onReveal(version.runId!) }, documentStatusText.task));
    })),
    (page.omitted ?? 0) > 0 && !page.nextCursor && h('small', {}, documentStatusText.omitted(page.omitted ?? 0)),
    page.nextCursor && h('button', { type: 'button', className: 'card-mini-btn', onClick: onMore }, documentStatusText.more));
}
