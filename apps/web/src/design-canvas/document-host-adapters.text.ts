// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  rhinoCloseHelp: 'Rhino 未提供安全关闭能力，请在 Rhino 中关闭。',
  ghCloseHelp: '需要同一宿主中的另一份 GH 文档安全执行关闭。',
  rhino: 'Rhino',
  gh: 'GH',
};

const en: typeof zh = {
  rhinoCloseHelp: 'Rhino does not offer a safe close operation. Close the document in Rhino.',
  ghCloseHelp: 'Another GH document in the same host is required to close this document safely.',
  rhino: 'Rhino',
  gh: 'GH',
};

export const documentHostAdaptersTextByLocale = { zh, en };
export const documentHostAdaptersText = pick<typeof zh>({ zh, en });
