// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  readFailed: '无法读取原生发布恢复信息，本次未发送。',
  mismatch: '原生发布恢复记录不匹配，未发送新操作。',
  baselineMismatch: '原生发布的恢复基线不一致。',
  saveFailed: '无法保存发布恢复信息，请恢复浏览器存储后核查原请求。',
  sourceMismatch: '原生来源与所选模块版本不一致。',
  newerVersion: '云端已有新版本，请查看最新版本后再发布原生修改。',
  snapshotIncomplete: '原生快照回执不完整，保留原请求等待核查。',
};

export const en: typeof zh = {
  readFailed: 'Could not read native publish recovery information. Nothing was sent.',
  mismatch: 'Native publish recovery record does not match. No new operation was sent.',
  baselineMismatch: 'Native publish recovery baseline is inconsistent.',
  saveFailed: 'Could not save publish recovery information. Restore browser storage, then check the original request.',
  sourceMismatch: 'The native source does not match the selected module version.',
  newerVersion: 'A newer cloud version exists. Review it before publishing native changes.',
  snapshotIncomplete: 'Native snapshot receipt is incomplete. The original request is retained for checking.',
};

export const nativeReturnFlowText = pick<typeof zh>({ zh, en });
