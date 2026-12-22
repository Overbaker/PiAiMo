// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { dialogText as text } from './dialog.text.js';
import { Dialog as Primitive } from 'radix-ui';
import { useRef, type ComponentProps, type ReactNode } from 'react';
import { Icon } from './icon.js';
import { cn } from './utils.js';

export const Dialog = Primitive.Root;
export const DialogClose = Primitive.Close;
export const DialogDescription = Primitive.Description;

const widths = { sm: 'w-[min(420px,calc(100vw-32px))]', md: 'w-[min(640px,calc(100vw-32px))]', lg: 'w-[min(960px,calc(100vw-48px))]' } as const;

/**
 * A modal over a dimmed canvas: focus is trapped, the rest of the page is inert and Escape closes.
 * Dialogs opened without a trigger return focus to whatever held it when they opened.
 */
export function DialogContent({ className, children, title, closeLabel = text.close, size = 'md', onOpenAutoFocus, onCloseAutoFocus, ...props }: ComponentProps<typeof Primitive.Content> & { title: ReactNode; closeLabel?: string; size?: keyof typeof widths }) {
  const opener = useRef(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined);
  return (
    <Primitive.Portal>
      <Primitive.Overlay className="fixed inset-0 z-[1000] bg-[color-mix(in_srgb,var(--md-sys-color-scrim)_32%,transparent)]" />
      <Primitive.Content aria-describedby={undefined}
        // Focus starts on the first control of the body rather than the close button.
        onOpenAutoFocus={event => { onOpenAutoFocus?.(event); if (event.defaultPrevented) return; const first = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-dialog-body] :is(input, select, textarea, button, [tabindex="0"]):not(:disabled)'); if (first) { event.preventDefault(); first.focus(); } }}
        onCloseAutoFocus={event => { onCloseAutoFocus?.(event); if (event.defaultPrevented) return; event.preventDefault(); if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); }}
        className={cn('fixed left-1/2 top-1/2 z-[1001] flex max-h-[calc(100vh-48px)]', widths[size], '-translate-x-1/2 -translate-y-1/2 flex-col rounded-[28px] border border-border bg-card font-sans text-[13px] text-card-foreground shadow-lg outline-none', className)} {...props}>
        <header className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
          <Primitive.Title className="m-0 text-[15px] font-medium">{title}</Primitive.Title>
          <Primitive.Close aria-label={closeLabel} className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.96] transition-transform outline-none">
            <Icon name="close" size={18} />
          </Primitive.Close>
        </header>
        <div data-dialog-body className="min-h-0 overflow-auto px-6 pb-6">{children}</div>
      </Primitive.Content>
    </Primitive.Portal>
  );
}
