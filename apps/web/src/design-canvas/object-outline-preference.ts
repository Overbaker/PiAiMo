// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { OBJECT_OUTLINES_KEY, showObjectOutlines } from './object-marks.js';

const changed = 'aimo-object-outlines-changed';
const subscribe = (listener: () => void) => {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(changed, listener); window.addEventListener('storage', listener);
  return () => { window.removeEventListener(changed, listener); window.removeEventListener('storage', listener); };
};
const fallback = new Map<string, boolean>();
/** The strip and existing mark-mode checkbox share the same per-user preference. */
export function useObjectOutlinePreference(key = OBJECT_OUTLINES_KEY): [boolean, (visible: boolean) => void] {
  const read = () => {
    try { return fallback.get(key) ?? showObjectOutlines(localStorage, key); } catch { return fallback.get(key) ?? true; }
  };
  const [visible, setVisible] = useState(read);
  useEffect(() => {
    const update = () => setVisible(read());
    update(); return subscribe(update);
  }, [key]);
  return [visible, value => {
    try { localStorage.setItem(key, value ? '1' : '0'); fallback.delete(key); } catch { fallback.set(key, value); }
    setVisible(value);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(changed));
  }];
}
