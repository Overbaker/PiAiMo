// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {AsyncLocalStorage} from 'node:async_hooks';
import type {PiDiagnostic} from './workflow-metrics.js';

/** Correlation stays request-local when Pi batches tools concurrently. */
export const routeContext = new AsyncLocalStorage<{parentId:string;requestId?:string;trigger:string;observe:(event:PiDiagnostic)=>void}>();
export function observeRoute(event: PiDiagnostic): void {
  try { routeContext.getStore()?.observe(event); } catch { /* Diagnostics do not authorize or reject work. */ }
}
