// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  sourceTooLarge: '此源文件超过 256 KiB 查看上限，请在原生编辑器中打开。',
  notUtf8: '此文件不是可查看的 UTF-8 源码。',
  moduleEditReturn: '修改后发布为新的模块版本，此版本保持不变。',
  fileEditReturn: '修改后上传，或在此保存为新版本。',
  exactOpen: '精确打开…',
  ghHandoff: '在 Grasshopper 中打开此固定版本；修改后在原生软件中发布为新版本。',
  pythonEditor: 'Rhino 脚本编辑器或本地 Python 编辑器',
  csharpEditor: 'Rhino 脚本编辑器或本地 C# 编辑器',
  localEditor: '本地编辑器',
  downloadToEditor: '下载此版本到原生编辑器',
  fileHandoff: (host: string, back: string) => `当前宿主没有打开源码文件的受控能力。下载的是此固定版本；工程、调试和运行请在${host}中进行；${back}`,
};
const en: typeof zh = {
  sourceTooLarge: 'This source file exceeds the 256 KiB viewing limit. Open it in a native editor.',
  notUtf8: 'This file is not viewable UTF-8 source code.',
  moduleEditReturn: 'Publish your changes as a new module version. This version stays unchanged.',
  fileEditReturn: 'Upload your changes, or save them here as a new version.',
  exactOpen: 'Open exact version…',
  ghHandoff: 'Open this pinned version in Grasshopper, then publish your changes as a new version in the native application.',
  pythonEditor: 'the Rhino script editor or a local Python editor',
  csharpEditor: 'the Rhino script editor or a local C# editor',
  localEditor: 'a local editor',
  downloadToEditor: 'Download this version for a native editor',
  fileHandoff: (host: string, back: string) => `This host cannot open source files through a controlled action. The download contains this pinned version. Use ${host} for development, debugging and running. ${back}`,
};

export const codeSourceModelTextByLocale = { zh, en };
export const codeSourceModelText = pick<typeof zh>({ zh, en });
