// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  wrongProject: '链接不是当前项目的工作流。',
  draftChanged: '工作流草稿已改变，请重新打开链接。',
  hierarchyChanged: '工作流层级已改变，请重新打开链接。',
  nodeMissing: '链接中的节点已不存在。',
  notSubworkflow: '链接目标不是可进入的子流程。',
};
const en: typeof zh = {
  wrongProject: 'This link is not a workflow in the current project.',
  draftChanged: 'The workflow draft has changed. Reopen the link.',
  hierarchyChanged: 'The workflow hierarchy has changed. Reopen the link.',
  nodeMissing: 'The linked node no longer exists.',
  notSubworkflow: 'The linked target is not a subworkflow you can enter.',
};

export const workflowLocationTextByLocale = { zh, en };
export const workflowLocationText = pick<typeof zh>({ zh, en });
