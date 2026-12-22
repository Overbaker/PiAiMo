// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  invalidInteger: '请输入有效整数',
  invalidNumber: '请输入有效数值',
  minimum: (minimum: number) => `不得小于 ${minimum}`,
  maximum: (maximum: number) => `不得大于 ${maximum}`,
  step: (step: number) => `步长为 ${step}`,
  boolean: '请选择开关值',
  string: '文字不得超过 4096 字符',
  option: '请选择列出的选项',
  fieldError: (label: string, reason: string) => `${label}: ${reason}`,
};
const en: typeof zh = {
  invalidInteger: 'Enter a valid integer',
  invalidNumber: 'Enter a valid number',
  minimum: (minimum: number) => `Must be at least ${minimum}`,
  maximum: (maximum: number) => `Must be at most ${maximum}`,
  step: (step: number) => `Use increments of ${step}`,
  boolean: 'Choose an on/off value',
  string: 'Text must be no longer than 4096 characters',
  option: 'Choose one of the listed options',
  fieldError: (label: string, reason: string) => `${label}: ${reason}`,
};

export const parameterErrorCopyTextByLocale = { zh, en };
export const parameterErrorCopyText = pick<typeof zh>({ zh, en });
