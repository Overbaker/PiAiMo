import type { ExecutionResult, ExecutionSubmit, InputBinding, OperationOrCode, ReportSummary, Run } from './generated/types.js';
import { canonicalJson, ContractValidationError } from './json.js';
import { checkTaskEvidence } from './task-evidence.js';

function invalid(message: string): never { throw new ContractValidationError(message); }

function checkBinding(binding: InputBinding, call: OperationOrCode): void {
  const stepIndex = binding.slot.stepIndex;
  if (call.kind !== 'sequence' && stepIndex !== undefined) invalid('Binding stepIndex requires a sequence.');
  const step = call.kind === 'sequence' ? call.steps[stepIndex ?? -1] : call;
  if (!step) invalid('Sequence input binding must select an existing step.');
  if (binding.slot.kind === 'code') {
    if (step.kind !== 'code') invalid('Code input binding requires a code step.');
    if (step.codeArtifactRef.artifactId !== binding.artifactRef.artifactId || step.codeArtifactRef.version !== binding.artifactRef.version) invalid('Code input binding must match codeArtifactRef.');
  } else if (step.kind !== 'operation') invalid('Parameter input binding requires an operation step.');
}

function checkExecutionSubmit(submit: ExecutionSubmit): void {
  const target = submit.target;
  const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
  const calls = submit.operationOrCode.kind === 'sequence' ? submit.operationOrCode.steps : [submit.operationOrCode];
  for (const call of calls) {
    if (call.kind !== 'code') continue;
    if (call.lane === 'CSharpCode' && (metadata?.targetKind !== 'Rhino' || metadata.scope !== 'RhinoDocument')) invalid('CSharpCode requires an explicit Rhino document target.');
    if (call.lane === 'GhCode' && (metadata?.targetKind !== 'Grasshopper' || metadata.scope !== 'GhComponent')) invalid('GhCode requires an explicit Grasshopper component target.');
  }
  const slots = new Set<string>();
  for (const binding of submit.inputBindings) {
    checkBinding(binding, submit.operationOrCode);
    const key = canonicalJson(binding.slot);
    if (slots.has(key)) invalid('An input slot must have exactly one artifact binding.');
    slots.add(key);
  }
  for (const binding of submit.deviceFileBindings ?? []) {
    if (binding.fileRef.deviceId !== target.deviceId) invalid('Device file input must belong to the execution target device.');
    const stepIndex = binding.slot.stepIndex;
    const call = submit.operationOrCode;
    if (call.kind !== 'sequence' && stepIndex !== undefined) invalid('Binding stepIndex requires a sequence.');
    const step = call.kind === 'sequence' ? call.steps[stepIndex ?? -1] : call;
    if (!step || step.kind !== 'operation') invalid('Device file input binding requires an existing operation step.');
    const key = canonicalJson(binding.slot);
    if (slots.has(key) || submit.deviceFileInputs?.some(input => canonicalJson(input.slot) === key)) invalid('An input slot must have exactly one file binding.');
    slots.add(key);
  }
}

function checkReport(report: ReportSummary): void {
  const exposed = [report.summary, ...report.warnings, ...report.compilation.diagnostics];
  if (exposed.some((text) => /(?:[A-Za-z]:[\\/]|\\\\[^\s\\]+\\|\/(?:home|root|tmp|var|Users|Windows)\/|data:[^;\s]+;base64,)/.test(text))) invalid('Public reports must redact local paths and inline binary data.');
  if (report.effects) {
    for (const family of ['created', 'deleted'] as const) {
      const count = report.effects[`${family}Count`];
      const ids = report.effects[`${family}Ids`];
      const truncated = report.effects[`${family}IdsTruncated`];
      if (truncated ? ids.length !== 0 : count !== ids.length) invalid('Effect counts and truncation markers disagree.');
    }
  }
}

function checkResult(result: ExecutionResult): void {
  if (result.report) {
    checkReport(result.report);
    if (result.snapshot.outcome !== result.report.status) invalid('Execution snapshot outcome must match the authoritative report.');
  }
  if (result.sourceEvidence === 'router_response' && result.report === null) invalid('Router response evidence requires a sanitized report.');
  if (result.sourceEvidence === 'router_query' && result.snapshot.resultCompleteness === 'complete') invalid('Router query cannot assert that the original typed response was recovered.');
  if (result.sourceEvidence === 'not_dispatched' && result.snapshot.outcome === 'succeeded') invalid('An execution that was not dispatched cannot claim host success.');
}

function checkRun(run: Run): void {
  if (canonicalJson(run.frozenDeviceFileRefs ?? []) !== canonicalJson(run.frozenInput.inputDeviceFileRefs ?? [])) invalid('Frozen device inputs must match the accepted immutable task input.');
  if (run.frozenDeviceFileRefs?.length && (!run.selectedTarget || run.frozenDeviceFileRefs.some(ref => ref.deviceId !== run.selectedTarget!.deviceId))) invalid('Frozen device inputs must remain bound to the selected task device.');
  if (run.phase === 'terminal' && run.outcome === 'cancelled') {
    if (!run.cancelSummary.modelStopped || run.executionSummaries.some((execution) => execution.outcome === 'unknown') || run.cancelSummary.executions.some((execution) => !execution.terminalConfirmed)) invalid('Cancelled product run requires model stop and confirmed execution terminals.');
  }
  if (run.phase === 'terminal' && run.outcome === 'succeeded' && run.executionSummaries.some((execution) => execution.outcome === 'unknown' || execution.resultCompleteness !== 'complete')) invalid('Successful product run requires reconciled, complete execution results.');
  if (run.inputRequest && run.inputRequest.runId !== run.runId) invalid('Input request must belong to the same product run.');
}

export function semanticCheck(name: string, value: unknown): void {
  checkTaskEvidence(name, value);
  const entry = value as Record<string, unknown>;
  if (name === 'ExecutionSubmit') checkExecutionSubmit(value as ExecutionSubmit);
  if (name === 'ExecutionResult') checkResult(value as ExecutionResult);
  if (name === 'ReportSummary') checkReport(value as ReportSummary);
  if (name === 'Run') checkRun(value as Run);
  if (name === 'Conversation' && entry.currentRun) checkRun(entry.currentRun as Run);
  if (name === 'DeviceEnvelope' || name.endsWith('Envelope')) {
    if (entry.kind === 'execution.submit') checkExecutionSubmit(entry.payload as ExecutionSubmit);
    if (entry.kind === 'execution.result') checkResult(entry.payload as ExecutionResult);
  }
  if (name === 'ProductEvent' || name.endsWith('Event')) {
    const payload = entry.payload as Record<string, unknown>;
    if (payload.runId !== undefined && payload.runId !== entry.runId) invalid('Event run identity disagrees with its payload.');
    if (payload.conversationId !== undefined && payload.conversationId !== entry.conversationId) invalid('Event conversation identity disagrees with its payload.');
    if (payload.executionId !== undefined && payload.executionId !== entry.executionId) invalid('Event execution identity disagrees with its payload.');
  }
}

