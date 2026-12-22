// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { interfaceError } from './interface-error.js';
import { libraryDrawerText } from './library-drawer.text.js';
import { LocalDraftControls, draftSizeLabel } from '../local-drafts/controls.js';
import { createElement as h, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Artifact, ArtifactRef, CanvasTaskArea, DesignResource, DownloadTicket } from '@aimo/contracts/web';
import { safeTicketUrl } from '../api.js';
import { askText } from '../dom.js';
import { renderPdfPage } from '../pdf-preview.js';
import { relativeTime } from '../stitch-landing.js';
import { Button } from '../ui/button.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuItemText, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/dropdown-menu.js';
import { Icon } from '../ui/icon.js';
import type { SymbolName } from '../ui/material-symbols.js';
import { Tooltip } from '../ui/tooltip.js';
import type { DesignCanvasController } from './controller.js';
import { uploadQueueFor } from './upload-queue.js';

type Category = 'image' | 'model' | 'document' | 'code' | 'native' | 'other';
type Filter = Category | 'all';

const categories: ReadonlyArray<{ id: Category; label: string; icon: SymbolName }> = [
  { id: 'image', label: libraryDrawerText.image, icon: 'image' },
  { id: 'model', label: libraryDrawerText.model, icon: 'deployed_code' },
  { id: 'document', label: libraryDrawerText.document, icon: 'description' },
  { id: 'code', label: libraryDrawerText.code, icon: 'code' },
  { id: 'native', label: libraryDrawerText.native, icon: 'account_tree' },
  { id: 'other', label: libraryDrawerText.other, icon: 'draft' },
];
const categoryOf = new Map(categories.map(value => [value.id, value]));

const nativeExtensions = new Set(['gh', 'ghx', '3dm']);
const modelExtensions = new Set(['glb', 'gltf', 'obj', 'fbx', 'stl', 'ifc', 'skp', 'ply', 'usdz', 'step', 'stp', '3ds', 'dae']);
const codeExtensions = new Set(['py', 'cs', 'js', 'mjs', 'ts', 'json', 'csx', 'vb', 'ghpython', 'yaml', 'yml', 'xml', 'sh']);
const documentExtensions = new Set(['pdf', 'dwg', 'dxf', 'svg', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'txt', 'md', 'rtf']);
const extension = (name: string): string => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';

/** The file kind a person recognises: the resource kind first, then the stored media type, then the file name. */
export function libraryCategory(resource: DesignResource | undefined, artifact: Artifact | undefined, name: string): Category {
  const ext = extension(artifact?.name ?? name);
  if (resource?.kind === 'live_document' || nativeExtensions.has(ext)) return 'native';
  if (artifact?.kind === 'image' || artifact?.mediaType.startsWith('image/')) return 'image';
  if (artifact?.kind === 'model' || artifact?.mediaType.startsWith('model/') || modelExtensions.has(ext)) return 'model';
  if (artifact?.kind === 'code' || artifact?.kind === 'json' || codeExtensions.has(ext)) return 'code';
  if (artifact?.kind === 'pdf' || artifact?.kind === 'drawing2d' || artifact?.mediaType === 'application/pdf' || artifact?.mediaType.startsWith('text/') || documentExtensions.has(ext)) return 'document';
  return 'other';
}

export interface LibraryItem {
  key: string;
  title: string;
  category: Category;
  resource?: DesignResource;
  artifact?: Artifact;
  updatedAt: string;
  placed: boolean;
  /** Its card is already an input of the next message. */
  input: boolean;
  trashed: boolean;
  sourceTitle?: string;
}

const formatSize = (bytes: number): string => bytes < 1024 ? libraryDrawerText.bytes(bytes) : bytes < 1024 ** 2 ? libraryDrawerText.kilobytes((bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)) : libraryDrawerText.megabytes((bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0));
const fileIcon = (item: LibraryItem): SymbolName => item.artifact?.kind === 'pdf' ? 'picture_as_pdf' : categoryOf.get(item.category)!.icon;

function metaLine(item: LibraryItem): string {
  const parts = [categoryOf.get(item.category)!.label];
  if (item.artifact) parts.push(`v${item.artifact.version}`, formatSize(item.artifact.size));
  const when = relativeTime(item.updatedAt);
  if (when) parts.push(when);
  return parts.join(' · ');
}

function placementIn(area: CanvasTaskArea | undefined, resource: DesignResource | undefined, artifact: Artifact | undefined) {
  return area?.placements.find(({ resourceRef: ref }) => resource && ref.kind === 'resource' && ref.resourceId === resource.resourceId
    || artifact && !resource?.sourceResourceId && ref.kind === 'artifact' && ref.resourceId === artifact.artifactId && ref.version === artifact.version);
}
function shownIn(area: CanvasTaskArea | undefined, resource: DesignResource | undefined, artifact: Artifact | undefined): { placed: boolean; input: boolean } {
  const placement = placementIn(area, resource, artifact);
  return { placed: !!placement, input: !!placement && !!area?.draft.references.some(card => card.cardId === placement.placementId) };
}

/* A preview ticket is shared by every card showing the same artifact version until shortly before it expires. */
const tickets = new Map<string, { url: string; expiresAt: number }>();
const pendingTickets = new Map<string, Promise<string>>();
function previewTicket(controller: DesignCanvasController, ref: ArtifactRef): Promise<string> {
  const key = `${ref.artifactId}@${ref.version}`, cached = tickets.get(key);
  if (cached && cached.expiresAt > Date.now() + 5000) return Promise.resolve(cached.url);
  let request = pendingTickets.get(key);
  if (!request) {
    request = controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: ref.artifactId }, body: { version: ref.version, purpose: 'preview' } })
      .then(ticket => { const url = safeTicketUrl(ticket.downloadUrl); tickets.set(key, { url, expiresAt: Date.parse(ticket.expiresAt) || 0 }); return url; })
      .finally(() => pendingTickets.delete(key));
    pendingTickets.set(key, request);
  }
  return request;
}

/** What a card can show as its thumbnail: the image itself, the first PDF page, or a stored preview image. */
function previewSource(artifact: Artifact | undefined): { ref: ArtifactRef; pdf: boolean } | undefined {
  if (!artifact || artifact.availability !== 'available') return undefined;
  if (artifact.mediaType.startsWith('image/') && artifact.mediaType !== 'image/vnd.dwg') return { ref: { artifactId: artifact.artifactId, version: artifact.version }, pdf: false };
  if (artifact.kind === 'pdf') return { ref: { artifactId: artifact.artifactId, version: artifact.version }, pdf: true };
  const preview = artifact.previewRefs[0];
  return preview ? { ref: preview, pdf: false } : undefined;
}

function Thumbnail({ controller, item }: { controller: DesignCanvasController; item: LibraryItem }) {
  const tile = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const source = previewSource(item.artifact), sourceKey = source ? `${source.ref.artifactId}@${source.ref.version}` : '';
  useEffect(() => {
    setUrl(null);
    const element = tile.current;
    if (!source || !element) return;
    let cancelled = false;
    const load = () => {
      previewTicket(controller, source.ref)
        .then(ticket => source.pdf ? renderPdfPage(sourceKey, ticket, 1).then(page => page.url) : ticket)
        .then(next => { if (!cancelled) setUrl(next); }, () => undefined);
    };
    if (typeof IntersectionObserver === 'undefined') { load(); return () => { cancelled = true; }; }
    // Thumbnails load only once their card scrolls near the drawer's viewport.
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); load(); } }, { rootMargin: '160px' });
    observer.observe(element);
    return () => { cancelled = true; observer.disconnect(); };
  }, [controller, sourceKey]); // The source object is rebuilt each render; its artifact version is the identity.
  return h('div', { ref: tile, className: `design-library-thumb is-${item.category}${url ? ' has-image' : ''}`, 'aria-hidden': true },
    url ? h('img', { src: url, alt: '', decoding: 'async', draggable: false, onError: () => setUrl(null) }) : h(Icon, { name: fileIcon(item), size: 28 }),
    item.placed && !item.trashed && h('span', { className: 'design-library-badge' }, h(Icon, { name: 'check', size: 12 }), libraryDrawerText.placed),
  );
}

export type Report = (message: string, error?: boolean) => void;

function CardMenu({ controller, item, busy, run }: { controller: DesignCanvasController; item: LibraryItem; busy: boolean; run: (work: (resource: DesignResource) => Promise<unknown>, success: string) => void }) {
  // A dialog opened from a menu item keeps focus; the menu does not pull it back to its trigger.
  const dialogPending = useRef(false);
  const later = (action: () => void) => () => { dialogPending.current = true; setTimeout(action, 0); };
  const rename = later(() => void askText(libraryDrawerText.resourceName, libraryDrawerText.name, item.title).then(title => { dialogPending.current = false; if (title?.trim()) run(value => controller.mutateResource(value, 'rename', title.trim()), libraryDrawerText.renamed); }));
  const copy = later(() => void askText(libraryDrawerText.createCopy, libraryDrawerText.name, libraryDrawerText.copyName(item.title)).then(title => { dialogPending.current = false; if (title?.trim()) run(value => controller.copyResource(value, title.trim()), libraryDrawerText.copied); }));
  return h(DropdownMenu, { modal: false },
    h(Tooltip, { content: libraryDrawerText.moreActions }, h(DropdownMenuTrigger, { asChild: true },
      h(Button, { variant: 'ghost', size: 'icon', className: 'design-library-more', 'aria-label': libraryDrawerText.moreActionsLabel(item.title), disabled: busy }, h(Icon, { name: 'more_vert', size: 18 })))),
    h(DropdownMenuContent, { align: 'end', 'aria-label': libraryDrawerText.resourceActions(item.title), onCloseAutoFocus: (event: Event) => { if (dialogPending.current) event.preventDefault(); } },
      h(DropdownMenuItem, { disabled: item.trashed, onSelect: rename }, h(Icon, { name: 'edit', size: 16 }), h(DropdownMenuItemText, {}, libraryDrawerText.rename)),
      h(DropdownMenuItem, { disabled: item.trashed, onSelect: copy }, h(Icon, { name: 'file_copy', size: 16 }), h(DropdownMenuItemText, {}, libraryDrawerText.createCopyMenu)),
      h(DropdownMenuSeparator, {}),
      item.trashed
        ? h(DropdownMenuItem, { onSelect: () => run(value => controller.mutateResource(value, 'restore'), libraryDrawerText.restored) }, h(Icon, { name: 'restore_from_trash', size: 16 }), h(DropdownMenuItemText, {}, libraryDrawerText.restoreFromTrash))
        : h(DropdownMenuItem, { destructive: true, onSelect: () => run(value => controller.mutateResource(value, 'trash'), libraryDrawerText.trashed) }, h(Icon, { name: 'delete', size: 16 }), h(DropdownMenuItemText, {}, libraryDrawerText.moveToTrash)),
    ));
}

/** `asInput`: opened from the dock, so the primary action places the item and makes it an input of the next message. */
export function LibraryCard({ controller, item, tabbable, onFocus, report, asInput = false }: { controller: DesignCanvasController; item: LibraryItem; tabbable: boolean; onFocus: () => void; report: Report; asInput?: boolean }) {
  const [busy, setBusy] = useState(false);
  const resolve = (): Promise<DesignResource> => item.resource ? Promise.resolve(item.resource) : controller.ensureArtifactResource(item.artifact!);
  const run = (work: (resource: DesignResource) => Promise<unknown>, success: string): void => {
    if (busy) return; setBusy(true); report(libraryDrawerText.saving);
    resolve().then(work).then(() => report(success), error => report(interfaceError(error, libraryDrawerText.actionFailed), true)).finally(() => setBusy(false));
  };
  const place = (): void => {
    if (busy || item.placed || item.trashed || !controller.active) return; setBusy(true);
    resolve().then(resource => controller.addResource(resource)).then(() => report(libraryDrawerText.placedMessage(item.title)), error => { report(interfaceError(error, libraryDrawerText.placeFailed), true); controller.report(error); }).finally(() => setBusy(false));
  };
  // Only a file version can be an input; a live document or device path keeps the ordinary place action.
  const input = asInput && !!item.artifact;
  const addInput = (): void => {
    if (busy || item.input || item.trashed || !controller.active) return; setBusy(true);
    resolve().then(resource => controller.addResourceAsInput(resource)).then(() => report(libraryDrawerText.inputMessage(item.title)), error => { report(interfaceError(error, libraryDrawerText.inputFailed), true); controller.report(error); }).finally(() => setBusy(false));
  };
  const act = input ? addInput : place;
  const primary = item.trashed
    ? h(Button, { variant: 'tonal', size: 'default', className: 'design-library-primary', disabled: busy, onClick: () => run(value => controller.mutateResource(value, 'restore'), libraryDrawerText.restored) }, h(Icon, { name: 'restore_from_trash', size: 16 }), libraryDrawerText.restore)
    : input
      ? h(Button, { variant: item.input ? 'ghost' : 'outline', size: 'default', className: 'design-library-primary', disabled: busy || item.input || !controller.active, onClick: addInput }, h(Icon, { name: item.input ? 'check' : 'add', size: 16 }), item.input ? libraryDrawerText.isInput : libraryDrawerText.useInput)
      : h(Button, { variant: item.placed ? 'ghost' : 'outline', size: 'default', className: 'design-library-primary', disabled: busy || item.placed || !controller.active, onClick: place }, h(Icon, { name: item.placed ? 'check' : 'add', size: 16 }), item.placed ? libraryDrawerText.placed : libraryDrawerText.place);
  return h('li', { className: 'design-library-cell' },
    h('article', {
      className: `design-library-card${item.trashed ? ' is-trashed' : ''}${item.placed ? ' is-placed' : ''}`,
      'aria-label': item.title, 'data-library-card': '', tabIndex: tabbable ? 0 : -1, onFocus,
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => { if (event.target === event.currentTarget && event.key === 'Enter') { event.preventDefault(); if (item.trashed) run(value => controller.mutateResource(value, 'restore'), libraryDrawerText.restored); else act(); } },
    },
      h(Thumbnail, { controller, item }),
      h('div', { className: 'design-library-card-text' },
        h(Tooltip, { content: item.title }, h('strong', { className: 'design-library-card-title' }, item.title)),
        h('span', { className: 'design-library-card-meta' }, metaLine(item)),
        item.sourceTitle !== undefined && h('span', { className: 'design-library-card-provenance' }, h(Icon, { name: 'file_copy', size: 12 }), item.sourceTitle ? libraryDrawerText.copySource(item.sourceTitle) : libraryDrawerText.projectCopy),
      ),
      h('div', { className: 'design-library-card-actions' }, primary, h(CardMenu, { controller, item, busy, run })),
    ));
}

function EmptyState({ icon, title, detail, action }: { icon: SymbolName; title: string; detail: string; action?: React.ReactNode }) {
  return h('div', { className: 'design-library-empty' },
    h('span', { className: 'design-library-empty-icon', 'aria-hidden': true }, h(Icon, { name: icon, size: 28 })),
    h('strong', {}, title), h('p', {}, detail), action);
}

/** Arrow keys move between cards by their on-screen position, so movement follows the grid across section breaks. */
function moveFocus(event: React.KeyboardEvent<HTMLElement>): void {
  const current = event.target as HTMLElement;
  if (!current.matches('[data-library-card]') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-library-card]')];
  const index = cards.indexOf(current); let next: HTMLElement | undefined;
  if (event.key === 'Home') next = cards[0];
  else if (event.key === 'End') next = cards.at(-1);
  else if (event.key === 'ArrowLeft') next = cards[index - 1];
  else if (event.key === 'ArrowRight') next = cards[index + 1];
  else {
    const from = current.getBoundingClientRect(), down = event.key === 'ArrowDown';
    let best = Infinity;
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (down ? rect.top < from.bottom - 1 : rect.bottom > from.top + 1) continue;
      const score = Math.abs(rect.top - from.top) * 4 + Math.abs(rect.left - from.left);
      if (score < best) { best = score; next = card; }
    }
  }
  if (!next) return;
  event.preventDefault(); next.focus(); next.scrollIntoView({ block: 'nearest' });
}

export function LibraryDrawer({ controller, isOpen, onClose, trashView, setTrashView, asInput = false }: {
  controller: DesignCanvasController;
  isOpen: boolean;
  /** Opened from the dock's "Add inputs from the project library" action. */
  asInput?: boolean;
  onClose: () => void;
  trashView: boolean;
  setTrashView: (value: boolean) => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const area = controller.active;
  const headingId = useId();
  const [input, setInput] = useState(''), [query, setQuery] = useState('');
  const composing = useRef(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [activeKey, setActiveKey] = useState<string>();
  const [status, setStatus] = useState<{ message: string; error: boolean }>();
  const [uploading, setUploading] = useState(false), [dropping, setDropping] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null), uploadArea = useRef<string | undefined>(undefined);
  const report: Report = (message, error = false) => setStatus({ message, error });
  // Confirmations fade after a while; errors stay until the next action replaces them.
  useEffect(() => {
    if (!status || status.error || status.message === libraryDrawerText.saving || status.message.startsWith(libraryDrawerText.localStaging) || status.message.startsWith(libraryDrawerText.uploading)) return;
    const timer = setTimeout(() => setStatus(current => current === status ? undefined : current), 8000);
    return () => clearTimeout(timer);
  }, [status]);

  const workflowsEnabled = controller.featureEnabled('design-workflows');
  const { current, trash } = useMemo(() => {
    const resources = state.resources.filter(resource => !controller.isGroupResource(resource.resourceId) && (workflowsEnabled || !['workflow', 'module'].includes(resource.kind)));
    const titles = new Map(resources.map(resource => [resource.resourceId, resource.title]));
    const fromResource = (resource: DesignResource): LibraryItem => {
      const artifact = controller.artifactForResource(resource);
      return {
        key: `resource:${resource.resourceId}`, title: resource.title, resource, ...(artifact ? { artifact } : {}),
        category: libraryCategory(resource, artifact, resource.title), updatedAt: resource.updatedAt,
        ...shownIn(area, resource, artifact), trashed: !!resource.trashedAt,
        ...(resource.sourceResourceId ? { sourceTitle: titles.get(resource.sourceResourceId) ?? '' } : {}),
      };
    };
    const direct = new Set(resources.filter(value => !value.sourceResourceId && value.artifactRef).map(value => `${value.artifactRef!.artifactId}@${value.artifactRef!.version}`));
    const implicit = state.artifacts.filter(artifact => artifact.availability === 'available' && !direct.has(`${artifact.artifactId}@${artifact.version}`)).map((artifact): LibraryItem => ({
      key: `artifact:${artifact.artifactId}@${artifact.version}`, title: artifact.name, artifact, category: libraryCategory(undefined, artifact, artifact.name),
      updatedAt: artifact.createdAt, ...shownIn(area, undefined, artifact), trashed: false,
    }));
    const newest = (a: LibraryItem, b: LibraryItem) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    return {
      current: [...resources.filter(value => !value.trashedAt).map(fromResource), ...implicit].sort(newest),
      trash: resources.filter(value => !!value.trashedAt).map(fromResource).sort(newest),
    };
  }, [workflowsEnabled, state.resources, state.artifacts, area]);

  const items = trashView ? trash : current;
  const present = categories.filter(category => items.some(item => item.category === category.id));
  const activeFilter: Filter = filter !== 'all' && !present.some(category => category.id === filter) ? 'all' : filter;
  const needle = query.trim().toLocaleLowerCase();
  const visible = items.filter(item => (activeFilter === 'all' || item.category === activeFilter)
    && (!needle || item.title.toLocaleLowerCase().includes(needle) || !!item.artifact?.name.toLocaleLowerCase().includes(needle)));
  const sections = activeFilter === 'all' && present.length > 1
    ? present.map(category => ({ category, items: visible.filter(item => item.category === category.id) })).filter(section => section.items.length)
    : [{ category: undefined, items: visible }];
  const tabbableKey = visible.some(item => item.key === activeKey) ? activeKey : visible[0]?.key;

  useEffect(() => { if (!isOpen) setDropping(false); }, [isOpen]);

  const clearFilters = () => { setInput(''); setQuery(''); setFilter('all'); };
  const upload = async (files: File[], areaId: string): Promise<void> => {
    setUploading(true);
    // The shared queue uploads in parallel and shows each file as a local card until it lands.
    try { report(libraryDrawerText.uploadProgress(controller.localStagingEnabled, files.length)); const result = await uploadQueueFor(controller).add(files, areaId); if (result.failed) report(result.error ?? libraryDrawerText.uploadFailed, true); else report(controller.localStagingEnabled ? libraryDrawerText.addedLocally(result.uploaded) : libraryDrawerText.uploaded(result.uploaded)); }
    catch (error) { report(interfaceError(error, libraryDrawerText.uploadFailed), true); }
    finally { setUploading(false); }
  };
  const chooseFiles = () => { uploadArea.current = controller.active?.areaId; fileInput.current?.click(); };
  const canUpload = !uploading && !!area;
  const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes('Files');

  const renderCard = (item: LibraryItem) => h(LibraryCard, { key: item.key, controller, item, tabbable: item.key === tabbableKey, onFocus: () => setActiveKey(item.key), report, asInput });
  const body = (() => {
    if (!items.length) return trashView
      ? h(EmptyState, { icon: 'delete', title: libraryDrawerText.emptyTrash, detail: libraryDrawerText.emptyTrashHint })
      : h(EmptyState, { icon: 'cloud_upload', title: libraryDrawerText.emptyLibrary, detail: controller.localStagingEnabled ? libraryDrawerText.emptyLocalHint : libraryDrawerText.emptyUploadHint, action: h(Button, { variant: 'default', size: 'default', className: 'design-library-empty-action', disabled: !canUpload, onClick: chooseFiles }, h(Icon, { name: 'upload', size: 16 }), libraryDrawerText.chooseFiles) });
    if (!visible.length) return h(EmptyState, { icon: 'search_off', title: needle ? libraryDrawerText.noMatch(query.trim()) : libraryDrawerText.noCategory, detail: libraryDrawerText.filterHint, action: h(Button, { variant: 'outline', size: 'default', onClick: clearFilters }, libraryDrawerText.clearFilters) });
    return h('div', { className: 'design-library-sections', onKeyDown: moveFocus },
      ...sections.map(section => h('section', { key: section.category?.id ?? 'all', className: 'design-library-section', 'aria-label': section.category ? `${section.category.label} · ${section.items.length}` : undefined },
        section.category && h('h3', { className: 'design-library-section-title', 'aria-hidden': true }, section.category.label, h('span', {}, section.items.length)),
        h('ul', { className: 'design-library-grid', role: 'list' }, ...section.items.map(renderCard)),
      )));
  })();

  return h('aside', {
    className: `design-task-drawer design-library-drawer ${isOpen ? 'is-open' : 'is-closed'}`,
    'aria-label': libraryDrawerText.title, 'aria-hidden': !isOpen, inert: !isOpen,
  },
    h('div', { className: 'design-task-drawer-header design-library-header' },
      h('div', { className: 'design-library-heading' },
        h('span', { className: 'drawer-title', id: headingId }, libraryDrawerText.title),
        h('span', { className: 'design-library-count', 'aria-label': libraryDrawerText.resourceCount(current.length) }, current.length),
        asInput && h('span', { className: 'design-library-purpose', role: 'note' }, libraryDrawerText.inputPurpose),
      ),
      h('div', { className: 'design-library-header-actions' },
        h(Tooltip, { content: libraryDrawerText.uploadHint }, h(Button, { variant: 'tonal', size: 'default', 'aria-label': controller.localStagingEnabled ? libraryDrawerText.addFiles : libraryDrawerText.uploadFiles, disabled: !canUpload, onClick: chooseFiles }, h(Icon, { name: 'upload', size: 16 }), controller.localStagingEnabled ? libraryDrawerText.add : libraryDrawerText.upload)),
        h(Tooltip, { content: libraryDrawerText.close }, h('button', { type: 'button', className: 'drawer-close-btn', onClick: onClose, 'aria-label': libraryDrawerText.closeLibrary }, h(Icon, { name: 'close', size: 18 }))),
      ),
    h('input', { ref: fileInput, type: 'file', multiple: true, hidden: true, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { const files = [...(event.target.files ?? [])], areaId = uploadArea.current; event.target.value = ''; if (files.length && areaId) void upload(files, areaId); } }),
    ),
    isOpen && h('div', {
      className: `design-library-body${dropping ? ' is-dropping' : ''}`,
      onDragOver: (event: React.DragEvent<HTMLDivElement>) => { if (!hasFiles(event) || !canUpload) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropping(true); },
      onDragLeave: (event: React.DragEvent<HTMLDivElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); },
      onDrop: (event: React.DragEvent<HTMLDivElement>) => {
        if (!hasFiles(event)) return; event.preventDefault(); setDropping(false);
        const files = [...event.dataTransfer.files], areaId = controller.active?.areaId;
        if (files.length && areaId && !uploading) { setTrashView(false); void upload(files, areaId); }
      },
    },
      h('div', { className: 'design-library-toolbar' },
        h('div', { role: 'group', 'aria-label': libraryDrawerText.resourceView, className: 'design-library-segmented' },
          h('button', { type: 'button', 'aria-pressed': !trashView, onClick: () => setTrashView(false) }, !trashView && h(Icon, { name: 'check', size: 14 }), libraryDrawerText.currentResources, h('span', { className: 'design-library-segment-count' }, current.length)),
          h('button', { type: 'button', 'aria-pressed': trashView, onClick: () => setTrashView(true) }, trashView && h(Icon, { name: 'check', size: 14 }), libraryDrawerText.trash, h('span', { className: 'design-library-segment-count' }, trash.length)),
        ),
        items.length > 0 && h('label', { className: 'design-library-search' },
          h(Icon, { name: 'search', size: 18 }),
          h('input', {
            type: 'search', value: input, placeholder: libraryDrawerText.searchPlaceholder, 'aria-label': libraryDrawerText.searchLibrary,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setInput(event.target.value); if (!composing.current) setQuery(event.target.value); },
            onCompositionStart: () => { composing.current = true; },
            onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement>) => { composing.current = false; setQuery(event.currentTarget.value); },
            onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Escape' && input) { event.preventDefault(); event.stopPropagation(); setInput(''); setQuery(''); } },
          }),
          input && h('button', { type: 'button', className: 'design-library-search-clear', 'aria-label': libraryDrawerText.clearSearch, onClick: () => { setInput(''); setQuery(''); } }, h(Icon, { name: 'close', size: 16 })),
        ),
        present.length > 1 && h('div', { role: 'group', 'aria-label': libraryDrawerText.filterByType, className: 'design-library-chips' },
          h('button', { type: 'button', className: 'design-library-chip', 'aria-pressed': activeFilter === 'all', onClick: () => setFilter('all') }, libraryDrawerText.all),
          ...present.map(category => h('button', { key: category.id, type: 'button', className: 'design-library-chip', 'aria-pressed': activeFilter === category.id, onClick: () => setFilter(category.id) },
            activeFilter === category.id && h(Icon, { name: 'check', size: 14 }), category.label, h('span', { className: 'design-library-chip-count' }, items.filter(item => item.category === category.id).length))),
        ),
      ),
      state.localDrafts.length > 0 && h('section', { className: 'design-library-local', 'aria-label': libraryDrawerText.localFiles },
      h('strong', {}, libraryDrawerText.localUsage(draftSizeLabel(state.localUsage?.bytes ?? 0))), h('small', {}, libraryDrawerText.localHint),
      state.localStorageError && h('small', { role: 'alert' }, state.localStorageError), h('button', { type: 'button', onClick: () => { void controller.cleanupLocalCopies().catch(error => controller.report(error)); } }, libraryDrawerText.cleanupCopies),
      ...state.localDrafts.filter(record => !record.promoted).map(record => h('article', { key: record.draftId, className: 'design-library-resource' }, h('strong', {}, record.name), h(LocalDraftControls, { controller, record })))),
      h('div', { className: 'design-library-scroll', 'aria-labelledby': headingId, role: 'region' }, body),
      dropping && h('div', { className: 'design-library-dropzone', 'aria-hidden': true }, h(Icon, { name: 'cloud_upload', size: 28 }), h('strong', {}, libraryDrawerText.dropHint)),
      status && h('p', { className: `design-library-status${status.error ? ' is-error' : ''}`, role: status.error ? 'alert' : 'status' }, status.message),
    ),
  );
}
