// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  publish: '发布原生修改',
  checking: '正在核查来源并保存原生快照…',
  saved: (version: string | number) => `已保存云端 v${version}；现有流程仍引用原版本。接口和运行环境仍待核验。`,
  unconfirmed: '发布结果未确认；再次点击会核查原请求。',
  saving: '正在保存原生修改…',
  note: '从已关联的原生文档捕获快照，保存为新版本；不运行定义，不替换流程引用。',
};

export const en: typeof zh = {
  publish: 'Publish native changes',
  checking: 'Checking the source and saving a native snapshot…',
  saved: (version: string | number) => `Cloud v${version} saved. Existing workflows still reference the original version. The interface and runtime environment still need verification.`,
  unconfirmed: 'Publish result is unconfirmed. Click again to check the original request.',
  saving: 'Saving native changes…',
  note: 'Capture a snapshot from the linked native document and save it as a new version. The definition is not run and workflow references are retained.',
};

export const nativeModuleReturnText = pick<typeof zh>({ zh, en });
