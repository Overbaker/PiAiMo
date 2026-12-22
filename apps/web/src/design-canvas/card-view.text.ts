import { pick } from '../i18n.js';

const zh = {
  properties: '属性',
  actions: '操作',
};
const en: typeof zh = {
  properties: 'Properties',
  actions: 'Actions',
};

export const cardViewText = pick<typeof zh>({ zh, en });
export const cardViewTextByLocale = { zh, en };
