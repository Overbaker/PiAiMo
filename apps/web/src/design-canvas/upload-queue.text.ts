import { pick } from '../i18n.js';

const zh = {
  incomplete: '上传未完成，请重试。',
};

const en: typeof zh = {
  incomplete: 'Upload did not complete. Try again.',
};

export const uploadQueueTextByLocale = { zh, en };
export const uploadQueueText = pick<typeof zh>({ zh, en });
