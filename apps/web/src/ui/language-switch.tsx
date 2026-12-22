// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { locale, setLocale } from '../i18n.js';
import { Button } from './button.js';
import { languageSwitchText as text } from './language-switch.text.js';

/** Toggles between Chinese and English; `beforeLeave` flushes pending edits before the page reloads in the new language. */
export function LanguageSwitch({ beforeLeave, className }: { beforeLeave?: () => Promise<void>; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const toggle = () => {
    setBusy(true);
    void setLocale(locale === 'zh' ? 'en' : 'zh', beforeLeave)
      .then((saved) => setBlocked(!saved), () => setBlocked(true))
      .finally(() => setBusy(false));
  };
  return (
    <Button variant="ghost" size="sm" className={className} disabled={busy} onClick={toggle}
      aria-label={text.label} title={blocked ? text.failed : text.label} lang={locale === 'zh' ? 'en' : 'zh-CN'}>
      {text.short}
    </Button>
  );
}
