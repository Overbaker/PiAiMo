// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h } from 'react';
import { Icon } from '../ui/icon.js';
import type { SymbolName } from '../ui/material-symbols.js';

type IconProps = { size?: number; className?: string };
const symbol = (name: SymbolName, fallbackSize: number) => ({ size = fallbackSize, className }: IconProps) => h(Icon, { name, size, ...(className ? { className } : {}) });

export const PlusIcon = symbol('add', 16);
export const ArrowUpIcon = symbol('arrow_upward', 16);
export const SparklesIcon = symbol('star_shine', 14);
export const CopyIcon = symbol('content_copy', 14);
export const CheckIcon = symbol('check', 14);
export const CloseIcon = symbol('close', 14);
export const SettingsIcon = symbol('settings', 16);
export const ChevronDownIcon = symbol('keyboard_arrow_down', 12);
export const MessageSquareIcon = symbol('chat_bubble', 14);
export const ExternalLinkIcon = symbol('open_in_new', 13);
export const ScaleIcon = symbol('compare', 13);
export const PaperclipIcon = symbol('attach_file', 14);
export const EditIcon = symbol('edit', 14);
export const HistoryIcon = symbol('history', 14);
export const KeyboardIcon = symbol('keyboard', 16);
