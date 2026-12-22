// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from './web-validation.js';
import { createProgramValidator } from './program-validation.js';

export * from './program-validation.js';
export const validateProgram = createProgramValidator(assertContract);
