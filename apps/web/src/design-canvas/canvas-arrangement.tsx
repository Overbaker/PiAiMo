// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useId, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Dialog, DialogContent, DialogDescription } from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import { ApiFailure } from '../api.js';
import { errorMessage } from './error-copy.js';
import type { DesignCanvasController } from './controller.js';
import { canvasArrangementText as text } from './canvas-arrangement.text.js';

export function CanvasArrangementForm({ selectionCount, submit, close }: { selectionCount: number; submit(intent: string): Promise<void>; close(): void }) {
  const [intent, setIntent] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const id = useId();
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent title={text.title} size="sm" aria-describedby={`${id}-scope`}>
      <form className="flex flex-col gap-3" onSubmit={async event => {
        event.preventDefault(); if (busy || !intent.trim()) return;
        setBusy(true); setError(undefined);
        try { await submit(intent.trim()); close(); }
        catch (failure) {
          const code = failure instanceof ApiFailure ? failure.detail.code : '';
          setError(code === 'canvas_planner_unavailable' ? text.unavailable
            : ['canvas_area_stale', 'canvas_command_scope_invalid'].includes(code) ? text.changed
            : failure instanceof Error ? errorMessage(failure) : text.unavailable);
        } finally { setBusy(false); }
      }}>
        <DialogDescription id={`${id}-scope`} className="m-0 text-muted-foreground">{text.scope}</DialogDescription>
        <p className="m-0 font-medium">{selectionCount ? text.selected(selectionCount) : text.all}</p>
        <label className="flex flex-col gap-1.5" htmlFor={id}>
          <span>{text.instruction}</span>
          <textarea id={id} autoFocus rows={3} required maxLength={2000} disabled={busy} value={intent}
            onChange={event => setIntent(event.target.value)} placeholder={text.placeholder}
            className="w-full resize-y rounded-lg border border-input bg-card p-3 text-[13px] text-foreground outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-60" />
        </label>
        {error && <p role="alert" className="m-0 text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={close}>{text.cancel}</Button>
          <Button type="submit" variant="default" disabled={busy || !intent.trim()}>{busy ? text.sending : text.submit}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Keep the selected scope fixed while the form is open; admission validates it again. */
export function openCanvasArrangement(controller: DesignCanvasController, areaId: string, selectedPlacementIds: readonly string[]): void {
  const selected = [...selectedPlacementIds], container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container); let closed = false;
  const close = () => { if (closed) return; closed = true; queueMicrotask(() => { root.unmount(); container.remove(); }); };
  root.render(<CanvasArrangementForm selectionCount={selected.length} submit={intent => controller.submitCanvasArrangement(areaId, intent, selected)} close={close} />);
}
