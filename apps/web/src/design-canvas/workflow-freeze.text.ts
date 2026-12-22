import { pick } from '../i18n.js';

const zh = {
  chooseDocument: (title: string) => `请为「${title}」选择一份文档。`,
};
const en: typeof zh = {
  chooseDocument: (title: string) => `Choose a document for “${title}”.`,
};

export const workflowFreezeTextByLocale = { zh, en };
export const workflowFreezeText = pick<typeof zh>({ zh, en });
