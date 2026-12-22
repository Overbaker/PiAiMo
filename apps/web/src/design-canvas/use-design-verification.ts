// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DesignCanvasController } from './controller.js';
import { DesignVerificationStore } from './design-verification-store.js';

/** Visibility limits source reconciliation; existing canvas events trigger reads without execution. */
export function attachVerificationRefresh(controller: Pick<DesignCanvasController, 'state' | 'subscribe'>, store: DesignVerificationStore, doc: Pick<Document, 'hasFocus' | 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document, win: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  let interval: ReturnType<typeof setInterval> | undefined;
  let eventTimer: ReturnType<typeof setTimeout> | undefined;
  let focused = typeof doc.hasFocus !== 'function' || doc.hasFocus();
  let previous = controller.state;
  const visible = () => doc.visibilityState !== 'hidden' && focused;
  const reconcile = () => { clearInterval(interval); store.setActive(visible()); if (visible()) { store.invalidate(); interval = setInterval(() => { void store.refresh(); }, 30_000); } };
  const focus = () => { focused = true; reconcile(); };
  const blur = () => { focused = false; store.setActive(false); clearInterval(interval); clearTimeout(eventTimer); eventTimer = undefined; };
  const unsubscribe = controller.subscribe(() => {
    const next = controller.state, changed = next.runs !== previous.runs || next.resources !== previous.resources || next.graphRelations !== previous.graphRelations || next.artifacts !== previous.artifacts;
    previous = next;
    if (changed && visible() && !eventTimer) eventTimer = setTimeout(() => { eventTimer = undefined; store.invalidate(); }, 250);
  });
  doc.addEventListener('visibilitychange', reconcile); win.addEventListener('focus', focus); win.addEventListener('blur', blur); win.addEventListener('online', reconcile);
  reconcile();
  return () => { clearInterval(interval); clearTimeout(eventTimer); unsubscribe(); doc.removeEventListener('visibilitychange', reconcile); win.removeEventListener('focus', focus); win.removeEventListener('blur', blur); win.removeEventListener('online', reconcile); store.dispose(); };
}
export function useDesignVerification(controller: DesignCanvasController, directionId?: string) {
  const store = useMemo(() => new DesignVerificationStore(controller.api, controller.state.projectId, directionId), [controller, directionId]);
  const view = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => attachVerificationRefresh(controller, store), [controller, store]);
  return { store, view };
}
