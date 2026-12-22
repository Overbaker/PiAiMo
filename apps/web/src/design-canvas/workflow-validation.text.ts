// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  closeSymbol: '×',
  nodeId: (id: string) => `（${id}）`,
  validating: '正在校验流程…',
  passed: '流程校验通过',
  passedHeading: '✓ 流程校验通过',
  close: '关闭校验结果',
  expandedNodes: (count: number) => `展开节点数：${count}`,
  executableRelations: (count: number) => `可执行关系数：${count}`,
  nodeMapping: (count: number) => `草稿节点映射（${count} 个实例路径）`,
  locateNode: (title: string) => `定位到节点 ${title}`,
  expandedInstances: (count: number) => `（${count} 个展开实例）`,
  failed: '流程校验失败',
  failedHeading: '✕ 流程校验失败',
  errorCode: (code: string) => `错误码：${code}`,
  failedSteps: '出错的步骤',
  locate: (title: string) => `定位到 ${title}`,
  instancePath: (path: string) => `（实例路径 ${path}）`,
  unlocated: '无法定位到具体节点',
};
const en: typeof zh = {
  closeSymbol: '×',
  nodeId: (id: string) => `(${id})`,
  validating: 'Validating workflow…',
  passed: 'Workflow validation passed',
  passedHeading: '✓ Workflow validation passed',
  close: 'Close validation results',
  expandedNodes: (count: number) => `Expanded nodes: ${count}`,
  executableRelations: (count: number) => `Executable relationships: ${count}`,
  nodeMapping: (count: number) => `Draft node mapping (${count} instance ${count === 1 ? 'path' : 'paths'})`,
  locateNode: (title: string) => `Locate node ${title}`,
  expandedInstances: (count: number) => `(${count} expanded ${count === 1 ? 'instance' : 'instances'})`,
  failed: 'Workflow validation failed',
  failedHeading: '✕ Workflow validation failed',
  errorCode: (code: string) => `Error code: ${code}`,
  failedSteps: 'Steps with errors',
  locate: (title: string) => `Locate ${title}`,
  instancePath: (path: string) => `(Instance path ${path})`,
  unlocated: 'Could not locate a specific node',
};

export const workflowValidationTextByLocale = { zh, en };
export const workflowValidationText = pick<typeof zh>({ zh, en });
