// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  evidence: { verified: '已验证', observed: '未验证' },
  state: { candidate: '候选', published: '已发布', stale: '较久未用', archived: '已归档', rejected: '已拒绝', revoked: '已撤销', superseded: '已被取代' },
  kind: { asked: '需求', worked: '有效做法', failed: '失败教训', parameter: '参数', method: '方法', host_fact: '宿主事实', manual: '手工写入' },
  shared: '共享',
  project: '项目',
  recall: (n: number) => `参考了 ${n} 条经验`,
};
const en: typeof zh = {
  evidence: { verified: 'verified', observed: 'unverified' },
  state: { candidate: 'candidate', published: 'published', stale: 'stale', archived: 'archived', rejected: 'rejected', revoked: 'revoked', superseded: 'superseded' },
  kind: { asked: 'request', worked: 'what worked', failed: 'what failed', parameter: 'parameter', method: 'method', host_fact: 'host fact', manual: 'manual' },
  shared: 'shared',
  project: 'project',
  recall: (n: number) => `Referenced ${n} ${n === 1 ? 'experience entry' : 'experience entries'}`,
};
export const experienceLibrariesTextByLocale = { zh, en };
export const experienceLibrariesText = pick<typeof zh>(experienceLibrariesTextByLocale);
