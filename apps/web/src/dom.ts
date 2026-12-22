// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(text: string, action: () => void, className = 'button subtle'): HTMLButtonElement {
  const node = element('button', className, text); node.type = 'button'; node.addEventListener('click', action); return node;
}
export function field(label: string, input: HTMLElement): HTMLLabelElement {
  const node = element('label', 'field'); node.append(element('span', 'field-label', label), input); return node;
}
export function option(value: string, label: string): HTMLOptionElement { const node = element('option', '', label); node.value = value; return node; }

export function showDialog(title: string, build: (content: HTMLElement, close: () => void) => void): HTMLDialogElement {
  const dialog = element('dialog', 'dialog');
  const header = element('header', 'dialog-header');
  const heading = element('h2', '', title); heading.id = `dialog-${crypto.randomUUID()}`; dialog.setAttribute('aria-labelledby', heading.id);
  header.append(heading, button('×', () => dialog.close(), 'icon-button close-button'));
  const content = element('div', 'dialog-content'); dialog.append(header, content);
  build(content, () => dialog.close());
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
  return dialog;
}

export { askText, confirmAction } from './ui/prompt-dialog.js';
