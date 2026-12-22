import { workerTextByLocale } from './worker.text.js';
import { pick, type Locale } from '../i18n.js';
import { hashDraftBlob } from './hash.js';
self.onmessage = (event: MessageEvent<{ blob: Blob; locale: Locale }>) => { void hashDraftBlob(event.data.blob).then(hash => self.postMessage({ hash }), error => self.postMessage({ error: error instanceof Error ? error.message : pick(workerTextByLocale, event.data.locale).failed })); };
