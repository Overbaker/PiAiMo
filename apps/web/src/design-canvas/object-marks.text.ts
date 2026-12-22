// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
const zh = {
  circledObjects: (n: number) => `圈中 ${n} 个对象`, noObjectsCircled: '未圈中对象', noObjectPositions: '此截图无对象位置',
  selectInHost: '在宿主里选中', selectedChip: (n: number, viewport: string) => `选中 ${n} · ${viewport}`,
  moreObjects: (n: number) => `还有 ${n} 个`, showObjects: '显示对象', hostClosed: '文档未打开；请在宿主中打开后重试',
  objectsOfClass: (name: string) => `所有 ${name}`, countOfClass: (name: string) => `所有 ${name}（计数）`,
};
const en: typeof zh = {
  circledObjects: n => `${n} objects circled`, noObjectsCircled: 'No objects circled', noObjectPositions: 'This capture has no object positions',
  selectInHost: 'Select in host', selectedChip: (n, viewport) => `Selected ${n} · ${viewport}`,
  moreObjects: n => `${n} more`, showObjects: 'Show objects', hostClosed: 'Document is closed; open it in the host and retry',
  objectsOfClass: name => `All ${name}`, countOfClass: name => `All ${name} (count)`,
};
export const objectMarksText = pick<typeof zh>({ zh, en });
export const objectMarksTextByLocale = { zh, en };
