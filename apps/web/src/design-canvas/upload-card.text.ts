// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  failed: '上传失败',
  waiting: '等待上传',
  uploading: '上传中',
  incomplete: '上传未完成',
  retry: '重试',
  remove: '移除',
  uploadLabel: (name: string) => `上传 ${name}`,
  progress: (name: string) => `${name} 上传进度`,
  pastedFilename: (stamp: string, index: number, extension: string | undefined) => `粘贴图片-${stamp}${index ? `-${index + 1}` : ''}.${extension}`,
  bytes: (size: number) => `${size} B`,
  kilobytes: (size: string) => `${size} KB`,
  megabytes: (size: string) => `${size} MB`,
};

const en: typeof zh = {
  failed: 'Upload failed',
  waiting: 'Waiting to upload',
  uploading: 'Uploading',
  incomplete: 'Upload did not complete',
  retry: 'Retry',
  remove: 'Remove',
  uploadLabel: (name: string) => `Upload ${name}`,
  progress: (name: string) => `${name} upload progress`,
  pastedFilename: (stamp: string, index: number, extension: string | undefined) => `pasted-image-${stamp}${index ? `-${index + 1}` : ''}.${extension}`,
  bytes: (size: number) => `${size} B`,
  kilobytes: (size: string) => `${size} KB`,
  megabytes: (size: string) => `${size} MB`,
};

export const uploadCardTextByLocale = { zh, en };
export const uploadCardText = pick<typeof zh>({ zh, en });
