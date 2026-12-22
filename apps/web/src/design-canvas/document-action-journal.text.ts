// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  readFailed: '无法读取文档操作的恢复记录，本次不会重新发送。',
  inputChanged: '这次文档操作的输入已改变，不能复用原请求身份。',
  saveFailed: '无法保存恢复信息，本次文档操作尚未发送。',
  checkPending: '请先核查尚未确认的文档操作。',
  openRecordFailed: '精确打开已确认，但绑定所需的打开记录未能保存；核查会复用原请求。',
  clearFailed: '文档操作已完成，但恢复记录未能清除；核查会复用原请求。',
};

const en: typeof zh = {
  readFailed: 'Could not read the document action recovery record. The action will not be resent.',
  inputChanged: 'The document action inputs changed. The original request ID cannot be reused.',
  saveFailed: 'Could not save recovery information. The document action has not been sent.',
  checkPending: 'Check the unconfirmed document actions first.',
  openRecordFailed: 'Exact open was confirmed, but its binding record could not be saved. Checking will reuse the original request.',
  clearFailed: 'The document action finished, but its recovery record could not be cleared. Checking will reuse the original request.',
};

export const documentActionJournalTextByLocale = { zh, en };
export const documentActionJournalText = pick<typeof zh>({ zh, en });
