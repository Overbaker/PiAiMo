import { pick } from '../i18n.js';

const zh = {
  cancel: '取消',
  confirm: '确认',
};
const en: typeof zh = {
  cancel: 'Cancel',
  confirm: 'Confirm',
};
export const promptDialogTextByLocale = { zh, en };
export const promptDialogText = pick<typeof zh>(promptDialogTextByLocale);
