// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { groupCardText } from './group-card.text.js';
import { createElement as h, useEffect, useRef } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { InputCheck, type InputToggle } from './input-check.js';
import { cardSides, sideHandle } from './intent-links.js';

const sidePosition = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;

export interface GroupCover { title: string; kindText?: string; preview?: string; requestPreview?(): void; body?: React.ReactNode; rotation?: 0 | 90 | 180 | 270 }
export interface GroupControls { members: number; rename(): void; ungroup(): void; collapsed?: boolean; toggle?(): void;
  /** Double-click: opens the group until a click on the canvas outside it, or closes it. */
  doubleClick?(): void; cover?: GroupCover; layers?: number; pending?: number; attention?: number; outputs?: number; showOutputs?(): void }
export interface GroupCardData extends Record<string, unknown> {
  title: string;
  verification?: { summary: string; open(): void };
  group?: GroupControls;
  reference?(): void;
  inputToggle?: InputToggle;
  intentHandles?: boolean;
  onOpenContextMenu?: (x: number, y: number) => void;
}
export type GroupNode = Node<GroupCardData, 'group-box'>;

/**
 * A named box around grouped cards. Only its title bar is the drag handle, so the open area of the box
 * never swallows a click meant for the canvas or a member; dragging the bar moves every member with it.
 * Double-clicking the title bar or the stacked cover opens and closes the group; renaming is on its menu.
 */
export function GroupCard({ data, selected }: NodeProps<GroupNode>) {
  const element = useRef<HTMLElement>(null), cover = data.group?.cover;
  useEffect(() => {
    if (!data.group?.collapsed || !cover?.requestPreview || cover.preview || !element.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) cover.requestPreview?.(); });
    observer.observe(element.current); return () => observer.disconnect();
  }, [data.group?.collapsed, cover?.preview, cover?.requestPreview]);
  const menu = (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); data.onOpenContextMenu?.(event.clientX, event.clientY); };
  return h('section', { ref: element, className: `design-group-box ${data.group?.collapsed ? 'is-stacked' : ''} ${selected ? 'is-selected' : ''}`, 'aria-label': groupCardText.groupLabel(data.title), onContextMenu: menu },
    h('header', { className: 'design-group-title card-drag-handle', onDoubleClick: (event: React.MouseEvent) => { event.stopPropagation(); if (data.group?.doubleClick) data.group.doubleClick(); else if (data.group?.toggle) data.group.toggle(); else data.group?.rename(); } },
      data.inputToggle && h(InputCheck, { input: data.inputToggle }),
      h('strong', { title: data.title }, data.title),
      data.verification && h('button', { type: 'button', className: 'design-verification-badge nodrag', onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.verification?.open(); } }, data.verification.summary),
      h('small', { className: 'design-group-count' }, groupCardText.cardCount(data.group?.members ?? 0)),
      // A collapsed group keeps what needs the user visible: open decisions, failed or blocked tasks, and its results.
      data.group?.pending ? h('span', { className: 'card-pending-badge', title: groupCardText.pendingCount(data.group.pending) }, data.group.pending) : null,
      data.group?.attention ? h('span', { className: 'card-attention-badge', title: groupCardText.attentionCount(data.group.attention) }, groupCardText.attention(data.group.attention)) : null,
      data.group?.outputs && data.group.showOutputs ? h('button', { type: 'button', className: 'card-group-outputs nodrag', onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.group?.showOutputs?.(); } }, groupCardText.outputs(data.group.outputs)) : null,
      // At the end of the title bar, so the rest of the bar still drags the group.
      data.group?.toggle && h('button', { type: 'button', className: 'design-group-toggle nodrag', 'aria-expanded': !data.group.collapsed, 'aria-label': data.group.collapsed ? groupCardText.expand(data.title) : groupCardText.collapse(data.title), onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.group?.toggle?.(); } }, data.group.collapsed ? '▸' : '▾'),
    ),
    data.group?.collapsed && h('div', { className: 'design-group-deck card-drag-handle', 'aria-label': groupCardText.cover(cover?.title ?? groupCardText.emptyGroup), onDoubleClick: (event: React.MouseEvent) => { event.stopPropagation(); if (data.group?.doubleClick) data.group.doubleClick(); else data.group?.toggle?.(); } },
      ...Array.from({ length: Math.max(0, (data.group.layers ?? 1) - 1) }, (_, index) => h('div', { key: index, className: 'design-group-layer', 'aria-hidden': true, style: { transform: `translate(${(index + 1) * 8}px, ${(index + 1) * 8}px)` } })),
      h('article', { className: 'design-group-cover' },
        h('header', {}, h('small', {}, cover?.kindText), h('strong', {}, cover?.title ?? groupCardText.emptyGroup)),
        cover?.body ? h('div', { className: 'design-group-cover-body', inert: true }, cover.body) : cover?.preview ? h('img', { src: cover.preview, alt: cover.title, draggable: false, style: { transform: `rotate(${cover.rotation ?? 0}deg)` } }) : h('div', { className: 'design-resource-placeholder' }, cover?.kindText ?? groupCardText.filesOutputs))),
    ...(data.intentHandles ? cardSides.map(side => h(Handle, { key: side, id: sideHandle(side), type: 'source', position: sidePosition[side], className: 'intent-handle nodrag nopan', 'aria-label': groupCardText.linkFrom(data.title, { top: groupCardText.top, right: groupCardText.right, bottom: groupCardText.bottom, left: groupCardText.left }[side]), title: groupCardText.dragLink })) : data.group?.collapsed ? cardSides.flatMap(side => (['source', 'target'] as const).map(type => h(Handle, { key: `${side}:${type}`, id: sideHandle(side), type, position: sidePosition[side], isConnectable: false, className: 'design-group-handle' }))) : []),
  );
}
