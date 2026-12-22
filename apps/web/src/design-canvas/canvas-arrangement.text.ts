// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
const zh = {
  title: '用 AI 整理画布', menu: '用 AI 整理…', scope: '仅调整当前画布排列，保留文件与模型内容。',
  selected: (count: number) => `已选 ${count} 张卡片`, all: '当前任务区的卡片', instruction: '如何排列？',
  placeholder: '例如：把选中的三张卡片放在一个分组里', submit: '整理画布', sending: '正在提交…', cancel: '取消',
  clarification: '画布未调整。请从“用 AI 整理”重新描述排列方式；文件或模型修改请在对话中提出。',
  unavailable: '画布整理暂不可用。输入已保留，请稍后重试。', changed: '卡片或任务区已变化，请关闭后重新选择。',
  pending: '上一次请求的状态尚未确认，请先重试原来的请求。', busy: '另一个请求正在提交，请稍后重试。',
};
const en: typeof zh = {
  title: 'Arrange canvas with AI', menu: 'Arrange with AI…', scope: 'Arrange this canvas only. File and model contents stay intact.',
  selected: count => `${count} cards selected`, all: 'Cards in this task area', instruction: 'How should they be arranged?',
  placeholder: 'For example: put the three selected cards in a group', submit: 'Arrange canvas', sending: 'Submitting…', cancel: 'Cancel',
  clarification: 'The canvas was not changed. Describe the arrangement again from Arrange with AI; request file or model changes in the conversation.',
  unavailable: 'Canvas arrangement is unavailable. Your text is preserved; try again later.', changed: 'The cards or task area changed. Close this form and select them again.',
  pending: 'The previous request is not confirmed. Retry that request first.', busy: 'Another request is being submitted. Try again shortly.',
};
export const canvasArrangementText = pick<typeof zh>({ zh, en });
