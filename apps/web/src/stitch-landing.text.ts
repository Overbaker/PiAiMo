// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  designLabel: '方案设计',
  designPlaceholder: '描述要设计的空间、建筑或产品方案…',
  parametricLabel: '参数化建模',
  parametricPlaceholder: '描述要在 Rhino / Grasshopper 中建立的参数化模型…',
  analysisLabel: '性能分析',
  analysisPlaceholder: '描述要分析的几何、结构或环境性能问题…',
  designTitle: '参数化立面百叶',
  designDescription: '按日照方向生成可调角度的外立面遮阳百叶。',
  designPrompt: '为南向办公立面设计一套按日照角度渐变的参数化遮阳百叶，并给出两种密度方案对比。',
  parametricTitle: '双曲面屋顶结构',
  parametricDescription: '建立双曲面屋面与支撑网格的参数化模型。',
  parametricPrompt: '在 Rhino 中建立 60m × 40m 的双曲面屋顶，生成可调密度的支撑网格并输出主要构件清单。',
  analysisTitle: '结构受力与轻量化',
  analysisDescription: '对选定构件做受力评估并提出减重方向。',
  analysisPrompt: '分析当前模型中主要承重构件的受力分布，指出可轻量化的部位并给出修改建议。',
  newDesign: '新设计探索',
  taskType: '任务类型：',
  justNow: '刚刚',
  minutes: (n: number) => `${n} 分钟前`,
  hours: (n: number) => `${n} 小时前`,
  days: (n: number) => `${n} 天前`,
  date: (date: Date, sameYear: boolean) => sameYear ? `${date.getMonth() + 1} 月 ${date.getDate()} 日` : `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`,
};
const en: typeof zh = {
  designLabel: 'Design',
  designPlaceholder: 'Describe the space, building or product to design…',
  parametricLabel: 'Parametric',
  parametricPlaceholder: 'Describe the parametric model to build in Rhino / Grasshopper…',
  analysisLabel: 'Analysis',
  analysisPlaceholder: 'Describe the geometry, structural or environmental question to analyze…',
  designTitle: 'Parametric facade louvers',
  designDescription: 'Sun-tracking shading louvers with adjustable angles.',
  designPrompt: 'Design parametric shading louvers for a south-facing office facade that vary with the sun angle, and compare two density options.',
  parametricTitle: 'Hyperbolic roof structure',
  parametricDescription: 'A parametric hyperbolic roof with its support grid.',
  parametricPrompt: 'In Rhino, build a 60 m × 40 m hyperbolic roof, generate a support grid with adjustable density and list the main members.',
  analysisTitle: 'Structural load and lightweighting',
  analysisDescription: 'Assess member stresses and find where to save weight.',
  analysisPrompt: 'Analyze the stress distribution in the main load-bearing members of the current model, point out where they can be lightened and suggest changes.',
  newDesign: 'New design',
  taskType: 'Task type: ',
  justNow: 'just now',
  minutes: (n: number) => `${n} min ago`,
  hours: (n: number) => `${n} h ago`,
  days: (n: number) => `${n} d ago`,
  date: (date: Date, sameYear: boolean) => date.toLocaleDateString('en', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }),
};
export const stitchLandingTextByLocale = { zh, en };
export const stitchLandingText = pick<typeof zh>(stitchLandingTextByLocale);
