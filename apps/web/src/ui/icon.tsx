// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { symbols, type SymbolName } from './material-symbols.js';

/** A Material Symbol drawn inline in the current text color; decorative unless labelled. */
export function Icon({ name, size = 16, className, label }: { name: SymbolName; size?: number; className?: string; label?: string }) {
  return (
    <svg viewBox="0 -960 960 960" width={size} height={size} fill="currentColor" className={className} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <path d={symbols[name]} />
    </svg>
  );
}
