// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  conversationUnavailable: '此会话不可用，无法修改或执行。',
  extensionNotSelected: (feature: string) => '此会话未选择扩展：' + feature,
  workflowsNotSelected: '此会话未选择 design-workflows 扩展。',
};
const en: typeof zh = {
  conversationUnavailable: 'This conversation is unavailable. Changes and execution are disabled.',
  extensionNotSelected: (feature: string) => 'This conversation has not selected the extension: ' + feature,
  workflowsNotSelected: 'This conversation has not selected the design-workflows extension.',
};

export const controllerFeatureTextByLocale = { zh, en };
export const controllerFeatureText = pick<typeof zh>({ zh, en });
