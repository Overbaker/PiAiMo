// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, type LocalAgentJob } from '@aimo/contracts/executor';

/** Leaves room in the 4 MiB device envelope for the reply wrapper and the job identity fields. */
export const SENDABLE_JOB_BYTES = 1024 * 1024;
const SUMMARY_CHARS = 16_384;

function resultText(result: unknown): string {
  const content = result && typeof result === 'object' ? (result as { content?: unknown }).content : undefined;
  if (!Array.isArray(content)) return '';
  return content.map(item => item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string' ? (item as { text: string }).text : '').join('\n');
}

/** Drops unpaired UTF-16 surrogates that a JSON contract refuses; slicing can create them at the cut. */
function wellFormed(text: string): string { return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu, ''); }

/** The contract's JsonValue string limit; Pi keeps up to 1 MiB of shell output in `structuredContent.output`. */
const STRUCTURED_OUTPUT_CHARS = 65_536 - 1024;

function valid(job: LocalAgentJob): boolean {
  try { assertContract<LocalAgentJob>('LocalAgentJob', job); return Buffer.byteLength(JSON.stringify(job)) <= SENDABLE_JOB_BYTES; } catch { return false; }
}

/**
 * Pi's shell tools already bound the model-visible text to 50 KB but keep the full output for programmatic
 * callers. Only that copy is cut, keeping its tail like Pi does, so the model sees the same result.
 */
function withBoundedStructuredOutput(job: LocalAgentJob): LocalAgentJob {
  const structured = job.result && typeof job.result.structuredContent === 'object' && job.result.structuredContent !== null && !Array.isArray(job.result.structuredContent) ? job.result.structuredContent as Record<string, unknown> : undefined;
  const output = structured?.output;
  if (typeof output !== 'string' || output.length <= STRUCTURED_OUTPUT_CHARS) return job;
  return { ...job, result: { ...job.result!, structuredContent: { ...structured, output: wellFormed(output.slice(-STRUCTURED_OUTPUT_CHARS)), truncated: true } } };
}

/**
 * A job the cloud cannot accept would be re-sent on every status and cancel, so it never converges.
 * The result is replaced by a bounded text summary; phase, outcome and identity stay as observed.
 */
export function sendableJob(job: LocalAgentJob): LocalAgentJob {
  const fitted = withBoundedStructuredOutput(job);
  if (fitted !== job && valid(fitted)) return fitted;
  let reason: string | undefined;
  try {
    assertContract<LocalAgentJob>('LocalAgentJob', job);
    if (Buffer.byteLength(JSON.stringify(job)) > SENDABLE_JOB_BYTES) reason = 'result_too_large';
  } catch (error) { reason = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'invalid_contract'; }
  if (!reason) return job;
  // Rebuilt from identity and lifecycle fields only, so nothing else that failed validation survives.
  const { jobId, parentRunId, deviceId, workspaceId, revision, phase, outcome, eventSequence, scopeDigest, runtimeVersion } = job;
  const error = wellFormed((`local_result_withheld:${reason}` + (job.error ? `; ${job.error}` : '')).slice(0, 2048));
  const text = wellFormed((resultText(job.result) || job.summary || '').slice(0, SUMMARY_CHARS));
  const identity = { jobId, parentRunId, deviceId, workspaceId, revision, phase, outcome, eventSequence, scopeDigest, runtimeVersion, error };
  const withOutputs: LocalAgentJob = { ...identity, outputs: job.outputs };
  const bare: LocalAgentJob = valid(withOutputs) ? withOutputs : { ...identity, outputs: [] };
  const withheld: LocalAgentJob = text ? { ...bare, summary: text } : bare;
  return valid(withheld) ? withheld : bare;
}
