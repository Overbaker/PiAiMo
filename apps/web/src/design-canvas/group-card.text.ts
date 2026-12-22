// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  groupLabel: (title: string) => `分组 ${title}`,
  cardCount: (count: number) => `${count} 张`,
  pendingCount: (count: number) => `${count} 项待你决定`,
  attentionCount: (count: number) => `${count} 项任务需要处理`,
  attention: (count: number) => `需处理 ${count}`,
  outputs: (count: number) => `成果 ${count}`,
  expand: (title: string) => `展开分组 ${title}`,
  collapse: (title: string) => `收起分组 ${title}`,
  cover: (title: string) => `封面 ${title}`,
  emptyGroup: '空分组',
  filesOutputs: '资料与成果',
  linkFrom: (title: string, side: string) => `${title} · 从${side}连线`,
  top: '上侧',
  right: '右侧',
  bottom: '下侧',
  left: '左侧',
  dragLink: '拖到另一张卡片建立意图连线',
};
const en: typeof zh = {
  groupLabel: (title: string) => `Group ${title}`,
  cardCount: (count: number) => `${count} ${count === 1 ? 'card' : 'cards'}`,
  pendingCount: (count: number) => `${count} ${count === 1 ? 'decision' : 'decisions'} waiting for you`,
  attentionCount: (count: number) => `${count} ${count === 1 ? 'task needs' : 'tasks need'} attention`,
  attention: (count: number) => `Needs attention ${count}`,
  outputs: (count: number) => `${count} ${count === 1 ? 'deliverable' : 'deliverables'}`,
  expand: (title: string) => `Expand group ${title}`,
  collapse: (title: string) => `Collapse group ${title}`,
  cover: (title: string) => `Cover ${title}`,
  emptyGroup: 'Empty group',
  filesOutputs: 'Files and deliverables',
  linkFrom: (title: string, side: string) => `${title} · Link from the ${side}`,
  top: 'top',
  right: 'right',
  bottom: 'bottom',
  left: 'left',
  dragLink: 'Drag to another card to create an intent link',
};

export const groupCardText = pick<typeof zh>({ zh, en });
export const groupCardTextByLocale = { zh, en };
