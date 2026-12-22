import { pick } from '../i18n.js';

const zh = {
  editHere: '修改此处',
};
const en: typeof zh = {
  editHere: 'Edit here',
};
export const marksTextByLocale = { zh, en };
export const marksText = pick<typeof zh>(marksTextByLocale);
