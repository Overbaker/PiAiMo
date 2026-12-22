// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { sourceEditorText as text } from './source-editor.text.js';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/languages/definitions/csharp/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/typescript/register.js';

export interface SourceEditorOptions { value: string; filename: string; readOnly: boolean; changed?(value: string): void }
export interface SourceEditorAccess { value(): string; replace(value: string): void; insert(value: string): void; /** Explicit edit mode; the viewer starts read-only. */ setReadOnly(readOnly: boolean): void; dispose(): void }

(globalThis as typeof globalThis & { MonacoEnvironment?: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new Worker('/source-editor-worker.js', { type: 'module', name: 'aimo-source-editor' }),
};

/** A text editor only: no compiler, package installation, terminal, or execution. */
export function mountSourceEditor(container: HTMLElement, options: SourceEditorOptions): SourceEditorAccess {
  const extension = options.filename.split('.').at(-1)?.toLowerCase();
  const language = extension === 'cs' ? 'csharp' : extension === 'py' ? 'python' : ['ts', 'tsx', 'js', 'jsx'].includes(extension ?? '') ? 'typescript' : 'plaintext';
  const model = monaco.editor.createModel(options.value, language);
  const editor = monaco.editor.create(container, {
    model, readOnly: options.readOnly, domReadOnly: options.readOnly, automaticLayout: true,
    ariaLabel: text.label(options.readOnly, options.filename), minimap: { enabled: false },
    scrollBeyondLastLine: false, wordWrap: 'on', fontSize: 13, tabSize: 2,
    quickSuggestions: false, parameterHints: { enabled: false },
  });
  const subscription = model.onDidChangeContent(() => options.changed?.(model.getValue()));
  // Saving is an explicit domain action in the surrounding UI.
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {});
  return {
    value: () => model.getValue(),
    replace: value => { if (value !== model.getValue()) model.setValue(value); },
    insert: text => { const selection = editor.getSelection(); if (selection && !editor.getOption(monaco.editor.EditorOption.readOnly)) { editor.pushUndoStop(); editor.executeEdits('aimo-parameter', [{ range: selection, text, forceMoveMarkers: true }]); editor.pushUndoStop(); } editor.focus(); },
    setReadOnly: readOnly => { editor.updateOptions({ readOnly, domReadOnly: readOnly, ariaLabel: text.label(readOnly, options.filename) }); },
    dispose: () => { subscription.dispose(); editor.dispose(); model.dispose(); },
  };
}
