// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Interface languages the web app ships; anything else falls back to English. */
export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'aimo.locale';

/** The first supported language in the browser's preference list. */
export function detectLocale(languages: readonly string[]): Locale {
  for (const tag of languages) {
    const lower = tag.toLowerCase();
    if (lower.startsWith('zh')) return 'zh';
    if (lower.startsWith('en')) return 'en';
  }
  return 'en';
}

/** An explicit choice saved on this browser, if storage is readable and holds a supported language. */
export function savedLocale(storage: Pick<Storage, 'getItem'> | undefined): Locale | undefined {
  try {
    const value = storage?.getItem(STORAGE_KEY);
    return value === 'zh' || value === 'en' ? value : undefined;
  } catch { return undefined; }
}

/** Saved choice first, then the browser's preference, then English. */
export function resolveLocale(storage: Pick<Storage, 'getItem'> | undefined, nav: Pick<Navigator, 'language' | 'languages'> | undefined): Locale {
  return savedLocale(storage)
    ?? (nav ? detectLocale(nav.languages?.length ? nav.languages : [nav.language]) : 'en');
}

const storageOf = (kind: 'localStorage' | 'sessionStorage'): Storage | undefined => { try { return globalThis[kind]; } catch { return undefined; } };
const readFrom = (kind: 'localStorage' | 'sessionStorage', key: string): string | null => { try { return storageOf(kind)?.getItem(key) ?? null; } catch { return null; } };
/** Session storage holds the choice only when persistent storage refused it, so it wins while present. */
export const browserChoice = { getItem: (key: string) => readFrom('sessionStorage', key) ?? readFrom('localStorage', key) };

export const locale: Locale = resolveLocale(browserChoice, typeof navigator === 'undefined' ? undefined : navigator);

/** Picks the current language's entry from a per-language table. */
export const pick = <T>(messages: Record<Locale, T>, lang: Locale = locale): T => messages[lang];

/** Keeps the document language in step with the interface for screen readers, fonts and hyphenation. */
export function applyDocumentLocale(): void {
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
}

function store(next: Locale): boolean {
  try {
    const storage = storageOf('localStorage');
    if (storage) {
      storage.setItem(STORAGE_KEY, next);
      try { storageOf('sessionStorage')?.removeItem(STORAGE_KEY); } catch { /* nothing stale can be read back either */ }
      return true;
    }
  } catch { /* fall back to this tab */ }
  try { const storage = storageOf('sessionStorage'); if (storage) { storage.setItem(STORAGE_KEY, next); return true; } } catch { /* no storage accepts it */ }
  return false;
}

/**
 * Saves the choice and reloads, because copy tables are evaluated once at module load.
 * `beforeLeave` lets the workbench flush pending edits first. Resolves false, without reloading, when no storage accepts the choice.
 */
export async function setLocale(next: Locale, beforeLeave?: () => Promise<void>): Promise<boolean> {
  if (next === locale) return true;
  if (!store(next)) return false;
  await beforeLeave?.();
  location.reload();
  return true;
}
