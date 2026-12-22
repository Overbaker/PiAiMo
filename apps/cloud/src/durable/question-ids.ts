// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AskInput } from '@aimo/host-api';

export interface ProjectedQuestionIdentity {
  questionId: string;
  id: string;
  options?: string[];
}

export function projectQuestionIdentities(questions: AskInput['questions']): ProjectedQuestionIdentity[] {
  const valid = (id: string) => id.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id);
  const used = new Set(questions.filter(question => valid(question.id)).map(question => question.id));
  return questions.map((question, index) => {
    let questionId = question.id;
    if (!valid(questionId)) {
      questionId = `question-${index + 1}`;
      while (used.has(questionId)) questionId += '-normalized';
      used.add(questionId);
    }
    return { questionId, id: question.id, ...(question.options ? { options: question.options } : {}) };
  });
}

export function projectedOptionId(index: number): string { return `option-${index + 1}`; }
