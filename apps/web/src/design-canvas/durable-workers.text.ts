// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  readFailed: '子任务暂时无法读取',
  stopFailed: '子任务停止失败，请重试',
  subtaskGroup: '子任务组',
  subtask: '子任务',
  stopping: ' · 停止中',
  queued: ' · 排队中',
  running: ' · 执行中',
  stop: '停止',
  completed: ' · 已完成',
  stopped: ' · 已停止',
  failed: ' · 失败',
};
const en: typeof zh = {
  readFailed: 'Subtasks are temporarily unavailable',
  stopFailed: 'Could not stop the subtask. Try again',
  subtaskGroup: 'Subtask group',
  subtask: 'Subtask',
  stopping: ' · Stopping',
  queued: ' · Queued',
  running: ' · Running',
  stop: 'Stop',
  completed: ' · Completed',
  stopped: ' · Stopped',
  failed: ' · Failed',
};

export const durableWorkersTextByLocale = { zh, en };
export const durableWorkersText = pick<typeof zh>({ zh, en });
