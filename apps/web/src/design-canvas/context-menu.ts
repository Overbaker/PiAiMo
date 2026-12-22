// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { contextMenuText } from './context-menu.text.js';
import { createElement as h, useRef } from 'react';
import { createPortal } from 'react-dom';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuItemText, DropdownMenuShortcut, DropdownMenuTrigger } from '../ui/dropdown-menu.js';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

export function formatShortcut(shortcut?: string): string | undefined {
  if (!shortcut) return undefined;
  if (isMac) return shortcut;
  return shortcut.replace(/⌘/g, 'Ctrl+').replace(/⌥/g, 'Alt+').replace(/⇧/g, 'Shift+');
}

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  description?: string;
  destructive?: boolean;
  /** Present for mutually exclusive choices; rendered as a radio item. */
  checked?: boolean;
  action: () => void;
}

export interface ContextMenuGroup {
  id: string;
  title?: string;
  items: ContextMenuItem[];
}

export interface ContextMenuState {
  x: number;
  y: number;
  targetType: 'canvas' | 'node' | 'edge';
  targetId?: string;
  groups: ContextMenuGroup[];
}

const menuName = { node: contextMenuText.cardActions, edge: contextMenuText.linkActions, canvas: contextMenuText.canvasActions } as const;

/**
 * The canvas context menu: a menu anchored at the pointer. Keyboard movement, collision with the
 * viewport, dismissal and focus return come from the menu primitive; focus goes back to whatever
 * held it when the menu opened.
 */
export function ContextMenu({ state, onClose }: { state: ContextMenuState; onClose: () => void }) {
  const opener = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
  if (!state.groups.some(group => group.items.length)) return null;
  const item = (entry: ContextMenuItem) => [
    h(DropdownMenuItemText, { key: 'label' }, entry.label, entry.description && h('small', { className: 'context-menu-reason' }, entry.description)),
    entry.shortcut ? h(DropdownMenuShortcut, { key: 'shortcut' }, formatShortcut(entry.shortcut)) : null,
  ];
  // Keep the pointer anchor outside transformed drawers as well as the menu content.
  return createPortal(h(DropdownMenu, { key: `${state.x}:${state.y}`, open: true, modal: false, onOpenChange: (open: boolean) => { if (!open) onClose(); } },
    h(DropdownMenuTrigger, { asChild: true }, h('span', { 'aria-hidden': true, tabIndex: -1, style: { position: 'fixed', left: state.x, top: state.y, width: 0, height: 0 } })),
    h(DropdownMenuContent, {
      align: 'start', side: 'right', sideOffset: 2, className: 'aimo-context-menu nodrag', 'aria-label': menuName[state.targetType], 'aria-labelledby': undefined,
      // Focus goes back to the opener only when nothing else took it, so clicking into a field outside keeps that field focused.
      onCloseAutoFocus: (event: Event) => { event.preventDefault(); const active = document.activeElement; if ((!active || active === document.body) && opener.current?.isConnected) opener.current.focus({ preventScroll: true }); },
    },
    ...state.groups.filter(group => group.items.length).flatMap((group, index, groups) => {
      const choice = group.items.some(entry => entry.checked !== undefined);
      const entries = choice
        ? h(DropdownMenuRadioGroup, { key: group.id, value: group.items.find(entry => entry.checked)?.id ?? '', 'aria-label': group.title },
          ...group.items.map(entry => h(DropdownMenuRadioItem, { key: entry.id, value: entry.id, disabled: entry.disabled, 'aria-keyshortcuts': formatShortcut(entry.shortcut), onSelect: () => entry.action() }, ...item(entry))))
        : h(DropdownMenuGroup, { key: group.id, 'aria-label': group.title },
          ...group.items.map(entry => h(DropdownMenuItem, { key: entry.id, disabled: entry.disabled, destructive: entry.destructive, title: entry.description, ...(entry.description ? { 'aria-label': entry.label } : {}), 'aria-keyshortcuts': formatShortcut(entry.shortcut), onSelect: () => entry.action() }, ...item(entry))));
      return [
        group.title ? h(DropdownMenuLabel, { key: `${group.id}:title`, 'aria-hidden': true }, group.title) : null,
        entries,
        index < groups.length - 1 ? h(DropdownMenuSeparator, { key: `${group.id}:separator` }) : null,
      ];
    }))), document.body);
}
