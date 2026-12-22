import { pick } from '../i18n.js';

const zh = {
  tooLarge: '文件超过服务端允许的大小。',
};

const en: typeof zh = {
  tooLarge: 'The file exceeds the server’s size limit.',
};

export const uploadReferenceTextByLocale = { zh, en };
export const uploadReferenceText = pick<typeof zh>({ zh, en });
