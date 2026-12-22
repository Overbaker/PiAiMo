// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  metadata: (name: string, version: number, hash: string) => `${name} · v${version} · ${hash}`,
  downloadFailed: '源码下载失败，请重新打开。',
  title: (name: string) => `源码 · ${name}`,
  reading: '正在读取此版本源码…',
  sourceArea: '源码区域',
  edit: '编辑',
  editing: (version: number) => `编辑中 · 保存后成为新版本，原 v${version} 保留；不会运行代码。`,
  discard: '放弃修改',
  readOnly: (version: number) => `只读 · v${version}`,
  saveVersion: '保存为新版本',
  saved: (version: number) => `已保存为 v${version}；未运行。`,
  saveFailed: '保存未完成，可重试。',
  saving: '正在保存…',
  nativeHandoff: '原生编辑器交接',
  nativeEditor: '原生编辑器',
  sourceTooLarge: '此源文件超过 256 KiB 查看上限，请在原生编辑器中打开。',
  readFailed: '源码无法读取。',
};
const en: typeof zh = {
  metadata: (name: string, version: number, hash: string) => `${name} · v${version} · ${hash}`,
  downloadFailed: 'Source download failed. Reopen it to try again.',
  title: (name: string) => `Source · ${name}`,
  reading: 'Reading this version\'s source…',
  sourceArea: 'Source area',
  edit: 'Edit',
  editing: (version: number) => `Editing · Saving creates a new version and keeps v${version}; code will not run.`,
  discard: 'Discard changes',
  readOnly: (version: number) => `Read-only · v${version}`,
  saveVersion: 'Save as new version',
  saved: (version: number) => `Saved as v${version}; code was not run.`,
  saveFailed: 'Save did not complete. Try again.',
  saving: 'Saving…',
  nativeHandoff: 'Native editor handoff',
  nativeEditor: 'Native editor',
  sourceTooLarge: 'This source file exceeds the 256 KiB viewing limit. Open it in a native editor.',
  readFailed: 'Source could not be read.',
};

export const codeSourceTextByLocale = { zh, en };
export const codeSourceText = pick<typeof zh>({ zh, en });
