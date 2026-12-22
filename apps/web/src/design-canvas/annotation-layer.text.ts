// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  position: (p0: string, p1: string) => `位置 ${p0},${p1}`,
  region: (p0: string, p1: string, p2: string, p3: string) => `区域 ${p0},${p1}–${p2},${p3}`,
};

const en: typeof zh = {
  position: (p0: string, p1: string) => `Position ${p0},${p1}`,
  region: (p0: string, p1: string, p2: string, p3: string) => `Region ${p0},${p1}–${p2},${p3}`,
};

export const annotationLayerTextByLocale = { zh, en };
export const annotationLayerText = pick<typeof zh>(annotationLayerTextByLocale);
