// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  localProcessing: '本机文件处理',
  component: '组件',
  document: '文档',
  native: '原生关联',
  creation: '创建来源',
  runtime: '运行时关联',
  unconfirmed: 'Rhino 关联未确认',
  rhinoDocument: 'Rhino 文档',
  alias: (host: string, scope: string, n: number) => `${host} ${scope} ${n}`,
  group: (instance: string, association: string) => `Rhino 实例 ${instance} · ${association}`,
};
const en: typeof zh = {
  localProcessing: 'Local file processing',
  component: 'component',
  document: 'document',
  native: 'Native association',
  creation: 'Creation source',
  runtime: 'Runtime association',
  unconfirmed: 'Rhino association unconfirmed',
  rhinoDocument: 'Rhino document',
  alias: (host: string, scope: string, n: number) => `${host} ${scope} ${n}`,
  group: (instance: string, association: string) => `Rhino instance ${instance} · ${association}`,
};
export const targetPresentationTextByLocale = { zh, en };
export const targetPresentationText = pick<typeof zh>(targetPresentationTextByLocale);
