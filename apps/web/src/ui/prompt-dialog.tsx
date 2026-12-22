// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useId, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from './button.js';
import { Dialog, DialogClose, DialogContent } from './dialog.js';
import { TooltipProvider } from './tooltip.js';
import { promptDialogText as labels } from './prompt-dialog.text.js';

/** Renders one dialog in its own root and resolves with its answer; each dialog settles on close too. */
function ask<T>(render: (settle: (value: T) => void) => ReactNode): Promise<T> {
  return new Promise(resolve => {
    const container = document.createElement('div'), root = createRoot(container);
    document.body.append(container);
    let done = false;
    const settle = (value: T) => { if (done) return; done = true; resolve(value); queueMicrotask(() => { root.unmount(); container.remove(); }); };
    root.render(<TooltipProvider>{render(settle)}</TooltipProvider>);
  });
}

function AskText({ title, label, initial, settle }: { title: string; label: string; initial: string; settle(value: string | null): void }) {
  const [value, setValue] = useState(initial), id = useId();
  return (
    <Dialog open onOpenChange={open => { if (!open) settle(null); }}>
      <DialogContent title={title} size="sm">
        <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); if (value.trim()) settle(value.trim()); }}>
          <label htmlFor={id} className="flex flex-col gap-1.5 text-muted-foreground">
            <span>{label}</span>
            <input id={id} autoFocus required maxLength={8192} value={value} onChange={event => setValue(event.target.value)}
              className="h-9 rounded-lg border border-input bg-card px-3 text-[13px] text-foreground outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30" />
          </label>
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button size="default">{labels.cancel}</Button></DialogClose>
            <Button type="submit" variant="default" size="default" disabled={!value.trim()}>{labels.confirm}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmAction({ title, message, confirmLabel, settle }: { title: string; message: string; confirmLabel: string; settle(value: boolean): void }) {
  return (
    <Dialog open onOpenChange={open => { if (!open) settle(false); }}>
      <DialogContent title={title} size="sm" onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-confirm]')?.focus(); }}>
        <p className="mb-4 mt-0 whitespace-pre-wrap">{message}</p>
        <div className="flex justify-end gap-2">
          <DialogClose asChild><Button size="default">{labels.cancel}</Button></DialogClose>
          <Button data-confirm variant="destructive" size="default" onClick={() => settle(true)}>{confirmLabel}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export const askText = (title: string, label: string, initial = ''): Promise<string | null> =>
  ask<string | null>(settle => <AskText title={title} label={label} initial={initial} settle={settle} />);

export const confirmAction = (title: string, message: string, confirmLabel: string): Promise<boolean> =>
  ask<boolean>(settle => <ConfirmAction title={title} message={message} confirmLabel={confirmLabel} settle={settle} />);
