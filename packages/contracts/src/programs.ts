import { assertContract } from './validate.js';
import { createProgramValidator } from './program-validation.js';

export * from './program-validation.js';
export const validateProgram = createProgramValidator(assertContract);
