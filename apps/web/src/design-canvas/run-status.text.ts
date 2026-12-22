// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  userCancelled: '已由你取消',
  idle: '空闲',
  running: '进行中',
  waiting: '等待你',
  completed: '已完成',
  blocked: '已受阻',
  failed: '失败',
  cancelled: '已取消',
  attention: '待核查',
  online: '在线',
  offline: '离线',
  revoked: '需重新授权',
  incompatible: '版本不兼容',
  operatorLock: '运维锁定的模型',
  userSingle: '你指定的模型',
  gate: '按复杂度路由',
  gateFallback: '路由不可用，使用强模型',
  parent: '沿用父任务模型',
  inherited: '延续同一工作包的模型',
  merge: '合并步骤按依赖选择',
  lockNotice: (models: string[]) => `运维已锁定 ${models.join('、')}，你的模型选择未生效`,
  auto: '自动',
  working: '工作视图',
  present: '呈现视图',
};
const en: typeof zh = {
  userCancelled: 'Cancelled by you',
  idle: 'Idle',
  running: 'In progress',
  waiting: 'Waiting for you',
  completed: 'Completed',
  blocked: 'Blocked',
  failed: 'Failed',
  cancelled: 'Cancelled',
  attention: 'Needs checking',
  online: 'Online',
  offline: 'Offline',
  revoked: 'Reauthorization required',
  incompatible: 'Incompatible version',
  operatorLock: 'Model locked by the operator',
  userSingle: 'Your selected model',
  gate: 'Routed by complexity',
  gateFallback: 'Routing unavailable, using the stronger model',
  parent: 'Using the parent task\'s model',
  inherited: 'Using the same work package\'s model',
  merge: 'Merge step model selected by dependencies',
  lockNotice: (models: string[]) => `The operator locked ${models.join(', ')}; your model selection was overridden`,
  auto: 'Auto',
  working: 'Working view',
  present: 'Presentation view',
};

export const runStatusText = pick<typeof zh>({ zh, en });
export const runStatusTextByLocale = { zh, en };
