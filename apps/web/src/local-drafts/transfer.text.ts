// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  sizeChanged: '本机文件大小已变化，请重新选择。',
  cloudMismatch: '云端文件校验不一致，本次未提交。',
  sizeLimit: '文件超过服务端允许的大小。',
  previousMismatch: '此前上传的文件校验不一致，请重新选择。',
};
const en: typeof zh = {
  sizeChanged: 'The local file size changed. Select it again.',
  cloudMismatch: 'Cloud file verification did not match. Nothing was submitted.',
  sizeLimit: 'The file exceeds the server size limit.',
  previousMismatch: 'Verification of the previous upload did not match. Select the file again.',
};
export const transferTextByLocale = { zh, en };
export const transferText = pick<typeof zh>(transferTextByLocale);
