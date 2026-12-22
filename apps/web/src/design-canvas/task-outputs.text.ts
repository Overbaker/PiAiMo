// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  locate: '定位到产出卡片',
  expandHint: '查看完整说明、成果与执行记录',
  expand: '展开',
  unplacedHint: (n: number) => `${n} 项产出还未放到画布，点击放到任务卡下方`,
  placeLabel: (total: number, unplaced: number) => `${total} 项产出，放置 ${unplaced} 项未放置的产出`,
  locateLabel: (n: number) => `${n} 项产出，定位产出卡片`,
  count: (n: number) => `${n} 项产出`,
};

const en: typeof zh = {
  locate: 'Locate output cards',
  expandHint: 'View full explanations, deliverables and execution records',
  expand: 'Expand',
  unplacedHint: (n: number) => `${n} ${n === 1 ? 'output is' : 'outputs are'} not on the canvas. Click to place below the task card`,
  placeLabel: (total: number, unplaced: number) => `${total} ${total === 1 ? 'output' : 'outputs'}, place ${unplaced} unplaced ${unplaced === 1 ? 'output' : 'outputs'}`,
  locateLabel: (n: number) => `${n} ${n === 1 ? 'output' : 'outputs'}, locate output cards`,
  count: (n: number) => `${n} ${n === 1 ? 'output' : 'outputs'}`,
};

export const taskOutputsTextByLocale = { zh, en };
export const taskOutputsText = pick<typeof zh>({ zh, en });
