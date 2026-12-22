import { assertContract } from './web-validation.js';
import { createProgramValidator } from './program-validation.js';

export * from './program-validation.js';
export const validateProgram = createProgramValidator(assertContract);
