// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  durable: 'Durable',
  legacy: '旧运行时',
  reading: '读取中…',
  projectRuntime: '项目运行时',
  currentDefault: (runtime: string) => `当前默认：${runtime}`,
  switchNote: '切换会冻结现有会话，并影响之后创建的会话。已准入的宿主执行会继续运行。',
  adminOnly: '仅项目管理员可切换运行时。',
  switchDurable: '切换到 Durable',
  previewCounts: (conversations: number, runs: number) => `${conversations} 个会话将变为只读，${runs} 个未完成的旧运行将被停止。`,
  previewNote: '数量以预览时为准，确认时服务器会重新检查。',
  confirm: '确认切换',
  processing: '正在处理…',
  runtimeLabel: (runtime: string) => `运行时 · ${runtime}`,
  runtime: '运行时',
};
const en: typeof zh = {
  durable: 'Durable',
  legacy: 'Legacy runtime',
  reading: 'Loading…',
  projectRuntime: 'Project runtime',
  currentDefault: (runtime: string) => `Current default: ${runtime}`,
  switchNote: 'Switching freezes existing conversations and affects new conversations. Accepted host executions will continue.',
  adminOnly: 'Only project administrators can switch the runtime.',
  switchDurable: 'Switch to Durable',
  previewCounts: (conversations: number, runs: number) => `${conversations} ${conversations === 1 ? 'conversation will' : 'conversations will'} become read-only; ${runs} unfinished legacy ${runs === 1 ? 'run will' : 'runs will'} be stopped.`,
  previewNote: 'Counts reflect this preview. The server will check again when you confirm.',
  confirm: 'Confirm switch',
  processing: 'Processing…',
  runtimeLabel: (runtime: string) => `Runtime · ${runtime}`,
  runtime: 'Runtime',
};

export const projectRuntimeControlTextByLocale = { zh, en };
export const projectRuntimeControlText = pick<typeof zh>({ zh, en });
