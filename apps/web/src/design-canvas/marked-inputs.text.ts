// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  drawFailed: '浏览器无法绘制标注图。',
  encodeFailed: '标注图编码失败。',
  unknownReason: '未知原因',
  generationFailed: (reason: string) => `标注图生成失败：${reason}；本次未发送。`,
};

const en: typeof zh = {
  drawFailed: 'The browser could not draw the marked image.',
  encodeFailed: 'Could not encode the marked image.',
  unknownReason: 'Unknown reason',
  generationFailed: (reason: string) => `Could not generate the marked image: ${reason}. Nothing was sent.`,
};

export const markedInputsTextByLocale = { zh, en };
export const markedInputsText = pick<typeof zh>({ zh, en });
