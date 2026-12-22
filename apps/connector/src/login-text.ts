// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export function callbackLanguage(header: string | undefined): 'zh' | 'en' {
  for (const preference of (header ?? '').split(',')) {
    const tag = preference.split(';')[0]!.trim().toLowerCase();
    if (tag.startsWith('zh')) return 'zh';
    if (/^en(?:-|$)/.test(tag)) return 'en';
  }
  return 'en';
}

export const loginText = {
  zh: {
    invalidUrl: '回调地址无效。',
    notFound: '未找到',
    stateMismatch: '登录状态与此设备不匹配。',
    alreadyReceived: '此回调已接收。',
    cancelled: 'AiMo 设备授权已取消，可关闭此页面。',
    invalidResponse: '授权响应无效。',
    success: '已返回 AiMo 执行端，请在执行端查看登录与连接状态。此页面可以关闭。',
  },
  en: {
    invalidUrl: 'Invalid callback URL.',
    notFound: 'Not found',
    stateMismatch: 'Login state does not match this device.',
    alreadyReceived: 'This callback has already been received.',
    cancelled: 'AiMo device authorization was cancelled. You can close this page.',
    invalidResponse: 'Authorization response is invalid.',
    success: 'Returned to the AiMo execution device. Check its login and connection status. You can close this page.',
  },
};
