// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  group: '分组',
  nameRequired: '分组需要一个名称。',
  selectCards: '至少选择两张可建组的卡片。',
  sameLevel: '只能把同一层级的卡片建为一组。',
  locked: '锁定的卡片不能建组。',
  cardLimit: '任务区卡片已达上限，无法再添加分组。',
  selectWorkflowNodes: '至少选择两个可建组的流程节点。',
  groupLimit: '这个流程视图的分组已达上限。',
  alreadyGrouped: '所选节点已在另一个分组中，请先解除该分组。',
  copyLimit: '任务区卡片已达上限，无法创建副本。',
  notGroup: '这不是一个分组。',
  selectNodes: '至少选择两个节点才能建组。',
  notReady: (count: number) => `${count} 张卡尚未就绪，未加入分组。`,
};
const en: typeof zh = {
  group: 'Group',
  nameRequired: 'Enter a name for the group.',
  selectCards: 'Select at least two cards that can be grouped.',
  sameLevel: 'Only cards on the same level can be grouped.',
  locked: 'Locked cards cannot be grouped.',
  cardLimit: 'The task area has reached its card limit. A group cannot be added.',
  selectWorkflowNodes: 'Select at least two workflow nodes that can be grouped.',
  groupLimit: 'This workflow view has reached its group limit.',
  alreadyGrouped: 'Selected nodes are already in another group. Ungroup them first.',
  copyLimit: 'The task area has reached its card limit. A copy cannot be created.',
  notGroup: 'This is not a group.',
  selectNodes: 'Select at least two nodes to create a group.',
  notReady: (count: number) => count === 1 ? '1 card is not ready yet and was not added to the group.' : `${count} cards are not ready yet and were not added to the group.`,
};

export const groupModelText = pick<typeof zh>({ zh, en });
export const groupModelTextByLocale = { zh, en };
