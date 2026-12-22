// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parameterError } from '@aimo/contracts/web';
import type { ParameterDefinition } from '@aimo/contracts/web';
import { parameterErrorCopyText, parameterErrorCopyTextByLocale } from './parameter-error-copy.text.js';

/** Translates known local validator results without changing validation or parameter labels. */
export function parameterErrorCopy(def: ParameterDefinition, value: unknown): string | null {
  const error = parameterError(def, value);
  if (!error) return null;
  const zh = parameterErrorCopyTextByLocale.zh, text = parameterErrorCopyText;
  const reasons: Array<[string, string]> = [
    [zh.invalidInteger, text.invalidInteger], [zh.invalidNumber, text.invalidNumber],
    [zh.boolean, text.boolean], [zh.string, text.string], [zh.option, text.option],
  ];
  if (def.minimum !== undefined) reasons.push([zh.minimum(def.minimum), text.minimum(def.minimum)]);
  if (def.maximum !== undefined) reasons.push([zh.maximum(def.maximum), text.maximum(def.maximum)]);
  if (def.step !== undefined) reasons.push([zh.step(def.step), text.step(def.step)]);
  const match = reasons.find(([reason]) => zh.fieldError(def.label, reason) === error);
  return match ? text.fieldError(def.label, match[1]) : error;
}
