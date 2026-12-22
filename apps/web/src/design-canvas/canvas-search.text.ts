// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  failed: '搜索未完成',
  findObjects: '查找画布对象',
  searchLevel: '搜索当前层级',
  placeholder: '查找本层资料或流程…',
  searchingProject: '正在搜索项目流程…',
  searchProject: '搜索项目流程',
  incomplete: '仅显示部分结果：部分流程不可访问或达到搜索上限。',
  projectMatches: (count: number) => `${count} 个项目流程匹配`,
  projectResults: '项目流程搜索结果',
  matches: (count: number) => `${count} 个匹配对象`,
  canvasResults: '画布搜索结果',
  showMore: '显示更多匹配对象',
};
const en: typeof zh = {
  failed: 'Search did not complete',
  findObjects: 'Find canvas objects',
  searchLevel: 'Search this level',
  placeholder: 'Find files or workflows on this level…',
  searchingProject: 'Searching project workflows…',
  searchProject: 'Search project workflows',
  incomplete: 'Partial results: some workflows are inaccessible or the search limit was reached.',
  projectMatches: (count: number) => `${count} matching project ${count === 1 ? 'workflow' : 'workflows'}`,
  projectResults: 'Project workflow search results',
  matches: (count: number) => `${count} matching ${count === 1 ? 'object' : 'objects'}`,
  canvasResults: 'Canvas search results',
  showMore: 'Show more matches',
};

export const canvasSearchText = pick<typeof zh>({ zh, en });
export const canvasSearchTextByLocale = { zh, en };
