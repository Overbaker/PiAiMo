// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  enterAnAnnotationOf1Characters: (p0: number) => `请填写 1–${p0} 字的标注内容。`,
  anotherEditorChangedThisAnnotationTheirChanges: '标注已被其他编辑修改；未覆盖对方的修改，此步已移除。',
  anotherEditorChangedThisAnnotationWhileYou: '这处标注在你编辑时已被其他编辑修改；未覆盖对方的修改，请查看最新内容后再改。',
  anotherEditorChangedThisAnnotationTheirChanges2: '这处标注已被其他编辑修改；未覆盖对方的修改。',
  addAnnotation: '添加标注',
  editAnnotation: '编辑标注',
  deleteAnnotation: '删除标注',
};

const en: typeof zh = {
  enterAnAnnotationOf1Characters: (p0: number) => `Enter an annotation of 1–${p0} characters.`,
  anotherEditorChangedThisAnnotationTheirChanges: 'Another editor changed this annotation. Their changes were preserved; this step was removed.',
  anotherEditorChangedThisAnnotationWhileYou: 'Another editor changed this annotation while you were editing. Their changes were preserved; review the latest content before editing again.',
  anotherEditorChangedThisAnnotationTheirChanges2: 'Another editor changed this annotation. Their changes were preserved.',
  addAnnotation: 'Add annotation',
  editAnnotation: 'Edit annotation',
  deleteAnnotation: 'Delete annotation',
};

export const annotationEditsTextByLocale = { zh, en };
export const annotationEditsText = pick<typeof zh>(annotationEditsTextByLocale);
