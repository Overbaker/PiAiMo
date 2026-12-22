// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  missingBoard: '画布链接缺少项目画布。',
  invalidLink: '画布资源链接无效。',
  invalidFormat: '画布资源链接格式或版本无效。',
  mismatch: '资源链接与项目画布不匹配。',
};
const en: typeof zh = {
  missingBoard: 'The canvas link is missing its project canvas.',
  invalidLink: 'Invalid canvas resource link.',
  invalidFormat: 'Invalid canvas resource link format or version.',
  mismatch: 'The resource link does not match the project canvas.',
};

export const locationText = pick<typeof zh>({ zh, en });
export const locationTextByLocale = { zh, en };
