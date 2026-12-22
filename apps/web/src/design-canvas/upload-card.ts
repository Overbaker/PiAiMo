// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { uploadCardText } from './upload-card.text.js';
import { createElement as h } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import type { LocalUpload, UploadQueue } from './upload-queue.js';

export type UploadNode = Node<{ upload: LocalUpload; retry(): void; remove(): void }, 'upload'>;

const formatSize = (bytes: number): string => bytes < 1024 ? uploadCardText.bytes(bytes) : bytes < 1048576 ? uploadCardText.kilobytes((bytes / 1024).toFixed(1)) : uploadCardText.megabytes((bytes / 1048576).toFixed(1));

/** The local stand-in for a file being uploaded; the artifact card takes its place when the upload completes. */
export function UploadCard({ data }: NodeProps<UploadNode>) {
  const { upload } = data, failed = upload.status === 'failed';
  return h('article', { className: `design-upload-card ${failed ? 'is-failed' : ''}`, 'aria-label': uploadCardText.uploadLabel(upload.name), 'aria-busy': !failed },
    h('header', {},
      h('span', { className: 'design-kind' }, failed ? uploadCardText.failed : upload.status === 'waiting' ? uploadCardText.waiting : uploadCardText.uploading),
      h('strong', { className: 'card-title', title: upload.name }, upload.name)),
    upload.previewUrl
      ? h('div', { className: 'design-preview-frame' }, h('img', { src: upload.previewUrl, alt: upload.name, draggable: false }))
      : h('div', { className: 'design-resource-placeholder' }, h('span', { className: 'placeholder-kind' }, upload.name), h('small', {}, formatSize(upload.size))),
    failed
      ? h('footer', { className: 'design-upload-status nodrag', role: 'alert' },
        h('span', {}, upload.error ?? uploadCardText.incomplete),
        h('button', { type: 'button', className: 'design-upload-action', onClick: data.retry }, uploadCardText.retry),
        h('button', { type: 'button', className: 'design-upload-action', onClick: data.remove }, uploadCardText.remove))
      : h('footer', { className: 'design-upload-status', role: 'status' },
        h('progress', { 'aria-label': uploadCardText.progress(upload.name) }),
        h('small', {}, formatSize(upload.size))),
  );
}

/** Local cards are view-only React Flow nodes: never selectable, draggable or saved to the task area. */
export function uploadNodes(entries: readonly LocalUpload[], queue: UploadQueue, cache: WeakMap<LocalUpload, UploadNode>): UploadNode[] {
  return entries.map(upload => {
    let node = cache.get(upload);
    if (!node) {
      node = { id: upload.id, type: 'upload', position: upload.position, width: upload.width, height: upload.height, measured: { width: upload.width, height: upload.height }, style: { width: upload.width, height: upload.height }, selectable: false, draggable: false, connectable: false, deletable: false, focusable: false, data: { upload, retry: () => queue.retry(upload.id), remove: () => queue.remove(upload.id) } };
      cache.set(upload, node);
    }
    return node;
  });
}

/** True while the person is typing, where a paste belongs to the field rather than the canvas. */
export function isTextEntry(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  return element.isContentEditable || !!element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor, [role="dialog"]');
}

/** A screenshot on the clipboard arrives as `image.png`; give it a name that survives in the library. */
export function pastedFiles(data: DataTransfer | null): File[] {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return [...(data?.files ?? [])].map((file, index) => /^image\.\w+$/i.test(file.name) ? new File([file], uploadCardText.pastedFilename(stamp, index, file.name.split('.').pop()), { type: file.type, lastModified: file.lastModified }) : file);
}
