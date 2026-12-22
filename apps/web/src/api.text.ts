// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  unknownOperation: 'Unknown API operation.',
  invalidTicket: '资料票据不属于当前服务。',
  networkUnavailable: '连接暂时中断。你的输入和画布编辑已保留。',
  request: '请求',
  upload: '上传',
  tooLarge: '内容超过服务或网关允许的大小',
  unauthorized: '登录或上传授权已失效，请刷新页面后重试',
  forbidden: '被服务器或安全网关拒绝，请联系管理员检查上传规则',
  rateLimited: '过于频繁，请稍后重试',
  unavailable: '服务或网关暂时不可用，请稍后重试',
  invalidResponse: '服务返回了无法识别的响应，操作结果尚未确认',
  missingParameter: (key: string) => `Missing route parameter: ${key}`,
  httpFailure: (action: string, reason: string, status: number) => `${action}${reason}（HTTP ${status}）。`,
};
const en: typeof zh = {
  unknownOperation: 'Unknown API operation.',
  invalidTicket: 'The file ticket does not belong to this service.',
  networkUnavailable: 'The connection was interrupted. Your input and canvas edits are saved.',
  request: 'Request',
  upload: 'Upload',
  tooLarge: ' exceeds the size limit of the service or gateway',
  unauthorized: ' authorization has expired. Refresh the page and try again',
  forbidden: ' was rejected by the server or security gateway. Ask your administrator to check the upload rules',
  rateLimited: ' rate limit reached. Try again later',
  unavailable: ' failed because the service or gateway is unavailable. Try again later',
  invalidResponse: ' received an unrecognized response. The result is unconfirmed',
  missingParameter: (key: string) => `Missing route parameter: ${key}`,
  httpFailure: (action: string, reason: string, status: number) => `${action}${reason} (HTTP ${status}).`,
};
export const apiTextByLocale = { zh, en };
export const apiText = pick<typeof zh>(apiTextByLocale);
