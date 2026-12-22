// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCatalog, OperationOrCode, TargetAddress } from '@aimo/contracts';
import { findExecutionOperation } from './execution-tools.js';

const administrative=new Set(['gh_create_document','gh_open_document','gh_save_document','gh_save_document_as','gh_close_document','gh_associate_rhino_document','new_document','open_document','save_document','save_document_as','close_document']);
/** Only the current target's observed catalog can grant an inspection exemption; caller labels cannot. */
export function isTrustedReadOnlyInspection(call: OperationOrCode, target: TargetAddress, catalog: CapabilityCatalog): boolean {
  if (catalog.deviceId !== target.deviceId || catalog.completeness === 'unknown' || !catalog.observedAt || !Number.isFinite(Date.parse(catalog.observedAt)) || catalog.routerStatus !== 'Ready' || target.kind !== 'router_local' && catalog.hostStatus !== 'Ready') return false;
  const steps = call.kind === 'sequence' ? call.steps : [call];
  return steps.length > 0 && steps.every(step => {
    if (step.kind !== 'operation') return false;
    try { return findExecutionOperation(catalog, target, step.name, step.version)?.mutability === 'read_only'; }
    catch { return false; }
  });
}

/** Alternatives in a code refusal must come from this target's exact observed identities. */
export function observedReadOnlyOperations(target: TargetAddress, catalog: CapabilityCatalog): string[] {
  return [...new Set(catalog.operations.filter(operation => isTrustedReadOnlyInspection({ kind: 'operation', name: operation.name, version: operation.version, parameters: {} }, target, catalog))
    .map(operation => `${operation.name}@${operation.version}`))].sort();
}

/** Unknown effects are conservatively modeling/view changes; observed queries are not. */
export function changesVisualResult(call:OperationOrCode,target:TargetAddress,catalog:CapabilityCatalog):boolean {
  if(target.kind==='router_local')return false;
  return (call.kind==='sequence'?call.steps:[call]).some(step=>{
    if(step.kind==='compose')return step.action==='ComponentApply';
    if(step.kind==='code')return true;
    return !administrative.has(step.name) && !isTrustedReadOnlyInspection(step,target,catalog);
  });
}

/**
 * D7 的 view-preparation 一行：哪些动作算**受控的**相机/显示准备。
 *
 * 为什么只认算子名、不认模型自述：真机 run `e9fffc16` 的三次设计修订被一个截图 API 缺陷
 * （`view.CaptureToBitmap` 忽略显示模式，只出线框）全部吃光。那个计数器已随 goal 模式移除，
 * 但「修图」与「改设计」仍必须分得开——两者的下一步动作完全不同，而如果让任意 C#/Python
 * 自称「只改相机」就算显示修复，这个区分会被一句注释绕开。所以这里不认 code，也不认
 * 不经目录逐步验证的 sequence：含代码或几何写入的组合仍按设计改动计。
 *
 * Grasshopper 走 `gh_prepare_preview`，Rhino 走 6.2 新增的 `prepare_viewport`（显示模式、投影、
 * 相机、按包围盒/对象取景）。两者之外的 lane 仍然没有合格出口，那时
 * `viewPreparationCapability()` 返回 undefined，调用方必须照实说缺能力而不是伪造一个出口。
 */
/** Trusted preparation versions; both installed 1.1.0 and visibility-preserving 1.2.0 GH hosts are supported. */
const trustedViewPreparation = new Map([['gh_prepare_preview', ['1.1.0', '1.2.0']], ['prepare_viewport', ['1.0.0']]]);
const isTrustedPreparationStep = (name: string, version: string): boolean => trustedViewPreparation.get(name)?.includes(version) === true;
/** The exact capture version a trusted inspection ends with; 1.1.0 since host-integration 9.1 made its fields optional. */
export const CAPTURE_VIEWPORT_VERSION = '1.1.0';
/**
 * The capture version a trusted sequence may end with on this catalog. A plugin that predates 9.1 exposes only
 * capture_viewport@1.0.0 (run a16daa18, 2026-09-28): its prepare+capture sequence was treated as a design change, so its
 * own capture counted as stale and every view cost two round trips. 1.0.0 differs from 1.1.0 only in required
 * fields, not in what it does, so it is trusted exactly when the catalog offers no 1.1.0 for the target.
 */
function trustedCaptureVersion(target: TargetAddress, catalog: CapabilityCatalog): string {
  return findExecutionOperation(catalog, target, 'capture_viewport', CAPTURE_VIEWPORT_VERSION) || !findExecutionOperation(catalog, target, 'capture_viewport', '1.0.0') ? CAPTURE_VIEWPORT_VERSION : '1.0.0';
}
export function isTrustedViewPreparation(call: OperationOrCode | undefined, target?: TargetAddress, catalog?: CapabilityCatalog): boolean {
  if (call?.kind === 'operation') return isTrustedPreparationStep(call.name, call.version)
    && (!target || !catalog || !!findExecutionOperation(catalog, target, call.name, call.version));
  if (call?.kind !== 'sequence' || !target || !catalog || !call.steps.length) return false;
  if (catalog.deviceId !== target.deviceId || catalog.completeness !== 'complete' || !catalog.observedAt || !Number.isFinite(Date.parse(catalog.observedAt)) || catalog.routerStatus !== 'Ready' || catalog.hostStatus !== 'Ready') return false;
  const captureVersion = trustedCaptureVersion(target, catalog);
  const captures = call.steps.flatMap((step, index) => step.kind === 'operation' && step.name === 'capture_viewport' && step.version === captureVersion ? [index] : []);
  if (captures.length !== 1 || captures[0] !== call.steps.length - 1) return false;
  let prepares = false;
  for (const step of call.steps) {
    if (step.kind !== 'operation') return false;
    const capability = findExecutionOperation(catalog, target, step.name, step.version);
    if (!capability) return false;
    if (isTrustedPreparationStep(step.name, step.version)) prepares = true;
    else if (capability.mutability !== 'read_only') return false;
  }
  return prepares;
}

/**
 * 目标上今天可用的受控显示修复出口；`undefined` 表示这条 lane 还没有合格出口，调用方必须照实
 * 说出来，而不是指向别的 lane 的算子。
 *
 * 这里、上面的白名单、以及 `sessions.ts` 里那处同义的内联判断（`execute()` 传给
 * `requireDeclared` 的 previewPreparation 实参）**必须保持同义**：三处任落下一处，受控算子就会
 * 一边被当成准备、一边被派发前的守卫当成普通设计改动挡掉。2026-09-16 接入 `prepare_viewport`
 * 时三处一起改过。
 */
export function viewPreparationCapability(target: TargetAddress): string | undefined {
  const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
  if (metadata?.targetKind === 'Grasshopper') return 'gh_prepare_preview';
  // 6.2 给 Rhino 补上了受控的显示模式/相机/取景准备，所以这条 lane 不再是"没有合格出口"。
  return metadata?.targetKind === 'Rhino' ? 'prepare_viewport' : undefined;
}
