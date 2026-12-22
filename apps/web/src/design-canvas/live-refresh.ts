// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'react';

/**
 * Re-runs `refresh` while `enabled`: every `intervalMs` while the page is visible, and at once when
 * the user returns to the page (typically after opening or closing a file in Rhino/GH). Never overlaps.
 */
export function useLiveRefresh(refresh: () => Promise<void>, enabled: boolean, intervalMs = 5_000): void {
  const latest = useRef(refresh); latest.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    let running = false, stopped = false;
    const tick = (): void => {
      if (running || stopped || document.visibilityState !== 'visible') return;
      running = true;
      void latest.current().catch(() => undefined).finally(() => { running = false; });
    };
    const onVisible = (): void => { if (document.visibilityState === 'visible') tick(); };
    const timer = setInterval(tick, intervalMs);
    window.addEventListener('focus', tick); document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearInterval(timer); window.removeEventListener('focus', tick); document.removeEventListener('visibilitychange', onVisible); };
  }, [enabled, intervalMs]);
}
