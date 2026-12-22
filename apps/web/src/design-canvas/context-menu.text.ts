import { pick } from '../i18n.js';

const zh = {
  cardActions: '卡片操作',
  linkActions: '连线操作',
  canvasActions: '画布操作',
};
const en: typeof zh = {
  cardActions: 'Card actions',
  linkActions: 'Link actions',
  canvasActions: 'Canvas actions',
};

export const contextMenuText = pick<typeof zh>({ zh, en });
export const contextMenuTextByLocale = { zh, en };
