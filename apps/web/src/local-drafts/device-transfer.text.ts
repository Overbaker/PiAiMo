// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  invalidEndpoint: '设计电脑文件通道地址无效，请使用云端同步。',
  waitForHash: '请等待本机文件校验完成。',
  sizeLimit: '文件超过设计电脑文件通道允许的大小。',
  originalMismatch: '设计电脑返回的原件校验不一致。',
  reconnected: '设计电脑已重新连接，请重新选择文件通道。',
  unauthorized: '文件通道尚未获得云端授权；本次未传原件。',
  unconfirmed: '设计电脑原件登记结果尚未确认，请重试同一次传输。',
  httpFailure: (status: number) => `设计电脑文件通道返回 HTTP ${status}。`,
  connectionFailed: (detail: string) => `无法连接本机设计电脑。请检查浏览器本地网络权限；原件仍保存在本机，可显式改用云端同步。${detail}`,
};
const en: typeof zh = {
  invalidEndpoint: 'The design computer file channel address is invalid. Use cloud sync.',
  waitForHash: 'Wait for local file verification to finish.',
  sizeLimit: 'The file exceeds the design computer file channel size limit.',
  originalMismatch: 'Verification of the original returned by the design computer did not match.',
  reconnected: 'The design computer reconnected. Select the file channel again.',
  unauthorized: 'The file channel has not been authorized by the cloud. No original was transferred.',
  unconfirmed: 'Registration of the original on the design computer is unconfirmed. Retry the same transfer.',
  httpFailure: (status: number) => `The design computer file channel returned HTTP ${status}.`,
  connectionFailed: (detail: string) => `Cannot connect to the local design computer. Check the browser's local network permissions. The original is still saved locally; you can choose cloud sync instead.${detail}`,
};
export const deviceTransferTextByLocale = { zh, en };
export const deviceTransferText = pick<typeof zh>(deviceTransferTextByLocale);
