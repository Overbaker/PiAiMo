// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { OperationCall, OperationCapability } from '@aimo/contracts';

/** Mirrors only the audited parameter-only guards of this exact native operation.
 * This is not a guarantee that an arbitrary Rhino macro is non-interactive. */
export function operationPreflight(call:OperationCall,capability:OperationCapability):string|undefined {
  if(capability.source!=='host' || capability.scope!=='RhinoDocument' || call.name!=='run_command' || call.version!=='1.0.0')return;
  const macro=typeof call.parameters.Macro==='string'?call.parameters.Macro.trim():'';
  if(!macro)return 'Macro must not be empty.';
  if(/aimo/i.test(macro))return 'AiMo internal commands cannot be invoked through run_command.';
  if(!/^[!-]/.test(macro))return "A macro must start with ! or -. This is only a shape check; for viewport framing prefer C# RhinoViewport APIs.";
}
