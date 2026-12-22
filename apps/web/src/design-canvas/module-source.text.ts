// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  reading: '正在读取所选版本的源码…',
  unavailable: '此源文件不可查看或超过 256 KiB，请使用原生编辑器。',
  downloadFailed: '源码下载失败，请重新打开。',
  tooLarge: '此源文件超过查看大小限制。',
  notUtf8: '此文件不是可查看的 UTF-8 源码。',
  readOnly: (moduleVersion: number, fileVersion: number) => `只读 · 模块 v${moduleVersion} · 文件 v${fileVersion}`,
  readFailed: '源码无法读取。',
  noGhSource: (explanation: string) => `此模块没有可查看的文本源码。${explanation}请使用下方“精确打开…”。`,
  noSource: '此模块没有可查看的文本源码。原生定义请使用对应软件编辑。',
  moduleSource: '模块源码',
  sourceFile: '源码文件',
  sourceArea: '只读源码区域',
  nativeHandoff: '原生编辑器交接',
  pinnedVersion: (explanation: string) => `这里查看固定版本。${explanation}`,
  downloadIncomplete: '下载未完成。',
};
const en: typeof zh = {
  reading: 'Reading the selected version\'s source…',
  unavailable: 'This source file is unavailable or exceeds 256 KiB. Use a native editor.',
  downloadFailed: 'Source download failed. Reopen it to try again.',
  tooLarge: 'This source file exceeds the viewing size limit.',
  notUtf8: 'This file is not viewable UTF-8 source code.',
  readOnly: (moduleVersion: number, fileVersion: number) => `Read-only · Module v${moduleVersion} · File v${fileVersion}`,
  readFailed: 'Source could not be read.',
  noGhSource: (explanation: string) => `This module has no viewable text source. ${explanation} Use “Open exact version…” below.`,
  noSource: 'This module has no viewable text source. Edit the native definition in its application.',
  moduleSource: 'Module source',
  sourceFile: 'Source file',
  sourceArea: 'Read-only source area',
  nativeHandoff: 'Native editor handoff',
  pinnedVersion: (explanation: string) => `You are viewing a pinned version. ${explanation}`,
  downloadIncomplete: 'Download did not complete.',
};

export const moduleSourceTextByLocale = { zh, en };
export const moduleSourceText = pick<typeof zh>({ zh, en });
