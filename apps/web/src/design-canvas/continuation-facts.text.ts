// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  reconciliation: '结果未确认',
  repair: '执行前失败',
  user: '执行失败，副作用未确认',
  unresolved: '执行事实未解决',
  hint: '不影响本轮继续执行；AiMo 会先核查再决定是否重做。',
  loading: '正在读取…',
  execution: (id: string, state: string, code?: string) => `执行 ${id} · ${state}${code ? ` · ${code}` : ''}`,
  previous: (id: string) => `来自上一轮 ${id}`,
  earlier: (id: string) => `来自更早的运行 ${id}`,
  title: (n: number) => `上一轮留下 ${n} 个未解决的执行事实`,
  showRemaining: (n: number) => `显示其余 ${n} 个`,
  remaining: (n: number) => `另有 ${n} 个`,
};

const en: typeof zh = {
  reconciliation: 'Result unconfirmed',
  repair: 'Failed before execution',
  user: 'Execution failed; side effects unconfirmed',
  unresolved: 'Execution fact unresolved',
  hint: 'This run can continue. AiMo will check the facts before deciding whether to rerun.',
  loading: 'Loading…',
  execution: (id: string, state: string, code?: string) => `Execution ${id} · ${state}${code ? ` · ${code}` : ''}`,
  previous: (id: string) => `From the previous run ${id}`,
  earlier: (id: string) => `From an earlier run ${id}`,
  title: (n: number) => `${n} unresolved execution ${n === 1 ? 'fact' : 'facts'} from the previous run`,
  showRemaining: (n: number) => `Show ${n} more`,
  remaining: (n: number) => `${n} more`,
};

export const continuationFactsTextByLocale = { zh, en };
export const continuationFactsText = pick<typeof zh>({ zh, en });
