// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  readFailed: '本地存储读取失败。',
  unavailable: '浏览器本地存储不可用；文件尚未保存，请导出或显式同步。',
  openFailed: '本地存储无法打开。',
  blocked: '请关闭旧版 AiMo 标签页后恢复本地资料。',
  saveIncomplete: '本地保存未完成。',
  invalidScope: '本地资料的账号或项目无效。',
  sizeMismatch: '本地文件大小与记录不一致。',
  missingOriginal: '本机原件已不可用，请重新选择文件。',
  dependencyChanged: '资料选择或版本已变化，请重新准备任务。',
  cyclicDependency: '本地资料包含循环依赖。',
};
const en: typeof zh = {
  readFailed: 'Local storage could not be read.',
  unavailable: 'Browser storage is unavailable. The file has not been saved; export it or sync it explicitly.',
  openFailed: 'Local storage could not be opened.',
  blocked: 'Close older AiMo tabs before recovering local files.',
  saveIncomplete: 'The local save did not complete.',
  invalidScope: 'The account or project for these local files is invalid.',
  sizeMismatch: 'The local file size does not match its record.',
  missingOriginal: 'The local original is unavailable. Select the file again.',
  dependencyChanged: 'The file selection or version changed. Prepare the task again.',
  cyclicDependency: 'The local files contain a circular dependency.',
};
export const storeTextByLocale = { zh, en };
export const storeText = pick<typeof zh>(storeTextByLocale);
