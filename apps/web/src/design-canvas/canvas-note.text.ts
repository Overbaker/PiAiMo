// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  note: '便签',
  readFailed: '便签内容读取失败。',
  empty: '便签内容为空。',
  enterContent: '请输入便签内容。',
  saveFailed: '便签保存失败',
  placeholder: '写点什么…',
  cancel: '取消',
  saving: '保存中…',
  save: '保存',
  editNote: '编辑便签',
  content: '便签内容',
  reading: '正在读取…',
  edit: '编辑',
  newNote: '新便签',
};
const en: typeof zh = {
  note: 'Note',
  readFailed: 'The note could not be read.',
  empty: 'The note is empty.',
  enterContent: 'Enter some text for the note.',
  saveFailed: 'The note could not be saved',
  placeholder: 'Write something…',
  cancel: 'Cancel',
  saving: 'Saving…',
  save: 'Save',
  editNote: 'Edit note',
  content: 'Note content',
  reading: 'Reading…',
  edit: 'Edit',
  newNote: 'New note',
};

export const canvasNoteText = pick<typeof zh>({ zh, en });
export const canvasNoteTextByLocale = { zh, en };
