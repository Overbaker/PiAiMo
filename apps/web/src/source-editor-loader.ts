// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { sourceEditorLoaderText as text } from './source-editor-loader.text.js';
import type { SourceEditorAccess, SourceEditorOptions } from './source-editor.js';

let stylesheet: Promise<void> | undefined;
export async function loadSourceEditor(container: HTMLElement, options: SourceEditorOptions): Promise<SourceEditorAccess> {
  if (!stylesheet) stylesheet = new Promise<void>((resolve, reject) => {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = '/source-editor.css';
    link.onload = () => resolve(); link.onerror = () => { stylesheet = undefined; link.remove(); reject(new Error(text.stylesFailed)); };
    document.head.append(link);
  });
  // A separate ESM entry keeps Monaco out of the normal workspace startup graph.
  const moduleUrl = '/source-editor.js';
  const [module] = await Promise.all([import(moduleUrl) as Promise<typeof import('./source-editor.js')>, stylesheet]);
  return module.mountSourceEditor(container, options);
}
