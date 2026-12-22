import { pick } from '../i18n.js';

const zh = {
  editPurpose: (purpose: string) => `连线用途：${purpose}，编辑`,
};
const en: typeof zh = {
  editPurpose: (purpose: string) => `Link purpose: ${purpose}, edit`,
};

export const intentEdgeText = pick<typeof zh>({ zh, en });
export const intentEdgeTextByLocale = { zh, en };
