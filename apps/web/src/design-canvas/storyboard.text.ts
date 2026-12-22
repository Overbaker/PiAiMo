// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  title: '故事板',
  close: '返回画布',
  purpose: '查看各任务区的进度与采纳成果；选择一项返回该任务区。',
  current: '当前任务区',
  notStarted: '尚未开始任务',
  areas: '项目任务区',
  empty: '暂无任务区',
  openArea: (title: string) => `进入任务区 ${title}`,
  adopted: (count: number) => `决定 · 采用 ${count} 项成果`,
  decision: (title: string) => `决定 · ${title}`,
  countsLoading: (loaded: number, total: number) => `状态读取中 · 已载入 ${loaded}/${total} 轮`,
};
const en: typeof zh = {
  title: 'Storyboard',
  close: 'Back to canvas',
  purpose: 'Review progress and adopted results across task areas. Select one to return to its canvas.',
  current: 'Current task area',
  notStarted: 'No tasks started',
  areas: 'Project task areas',
  empty: 'No task areas yet',
  openArea: (title: string) => `Open task area ${title}`,
  adopted: (count: number) => `Decision · ${count} adopted results`,
  decision: (title: string) => `Decision · ${title}`,
  countsLoading: (loaded: number, total: number) => `Loading status · ${loaded}/${total} turns read`,
};
export const storyboardText = pick<typeof zh>({ zh, en });
