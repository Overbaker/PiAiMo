// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Keep discovery truthful while constraining the model's executable surface. */
export const AGENT_BLOCKED_OPERATIONS: ReadonlySet<string> = new Set(['run_command']);
export const AGENT_OPERATION_GUIDANCE = 'run_command is unavailable to the agent. Select a dedicated observed operation; if none fits, discover the appropriate C# lane and use host APIs directly (RhinoViewport camera/ZoomBoundingBox for framing), not command macros.';
