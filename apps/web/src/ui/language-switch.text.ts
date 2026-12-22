import { pick } from '../i18n.js';

const zh = { label: '切换到英文', short: 'EN', failed: '无法保存语言选择：浏览器禁止本地存储。' };
export const languageSwitchText = pick<typeof zh>({ zh, en: { label: 'Switch to Chinese', short: '中', failed: 'The language choice cannot be saved: this browser blocks local storage.' } });
