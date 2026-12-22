// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  selected: '所选任务',
  notLoaded: '未加载',
  sendHint: '发送时由云端判定延续或分支',
  continueHint: '将延续当前对话',
  branchHint: '将从此处分支',
  hint: (continues: boolean) => `${continues ? zh.continueHint : zh.branchHint}（云端受理时最终判定）`,
};

const en: typeof zh = {
  selected: 'Selected task',
  notLoaded: 'Not loaded',
  sendHint: 'The cloud decides whether to continue or branch when you send',
  continueHint: 'Will continue this conversation',
  branchHint: 'Will branch from here',
  hint: (continues: boolean) => `${continues ? en.continueHint : en.branchHint} (confirmed when the cloud accepts it)`,
};

export const taskInputTextByLocale = { zh, en };
export const taskInputText = pick<typeof zh>({ zh, en });
