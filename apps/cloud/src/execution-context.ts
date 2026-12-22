// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { Artifact, ArtifactRef, ExecutionResult, TaskInlineResult } from '@aimo/contracts';
import type { ArtifactContextPort } from './artifact-context.js';
import { decodeRetained, parseRetained, readArtifactSlice, unreadableReason } from './artifact-slice.js';
import { CloudError, fail } from './store.js';

const key = (ref: ArtifactRef) => `${ref.artifactId}:${ref.version}`;

/**
 * How many bytes of a retained result go straight into the model's tool result.
 *
 * 🔴 This was 7168 and it cost real round trips. A real `investigate_scene` receipt
 * measured 8165 bytes, so it came back `partial` with a "read the rest" warning and the
 * model spent two extra turns fetching what the operation had already bounded for it
 * (Web run 35d40596, 2026-09-16).
 *
 * Why a bigger budget is not simply more context: **the model reads the artifact anyway**.
 * Those bytes enter the prompt either way; splitting them only buys extra turns. Splitting
 * earns its keep only when the model would *not* have read the remainder — the large-result
 * case the slice reader still handles.
 *
 * 32768 is the contract's own bound for this envelope, and the investigation snapshot in
 * the same contract file already uses it — the two describe one thing (a bounded,
 * decision-ready result), so they now agree on purpose rather than by accident. The bound
 * was raised from 8192 in `TaskInlineResult.summary` after measuring that a real bounded
 * receipt needs ~8725 bytes to arrive whole; at 8192 it was 533 bytes short and the model
 * paid a round trip for the difference. See RESULT-PROJECTION.md. */
const INLINE_RESULT_BYTES = 24 * 1024;

/**
 * Largest single value carried whole. Half the budget, not a quarter: a bounded operation's
 * biggest section is legitimately a large fraction of its own summary — the real receipt's
 * `Selectors` is 3206 bytes, 39% of this budget. The runaway-item protection that matters is
 * the running total check in the slice reader, which still stops the projection at the budget.
 *
 * Measured on the real receipt: cap 2048 omitted `/Selectors` and `/Profiles` and inlined
 * 3135 bytes; cap 4096 omits nothing and inlines 7722.
 */
const INLINE_ITEM_BYTES = INLINE_RESULT_BYTES / 2;

/** The contract's bound on the whole `TaskInlineResult`, measured as serialized (escaped) JSON bytes. */
const CONTRACT_BYTES = 32768;
/** Headroom for rounding between our measure and the contract's canonical serialization. */
const ENVELOPE_SLACK = 64;

/** Prints worth echoing inline. Beyond this the retained artifact stays the source. */
const INLINE_PRINT_LINES = 32;
/** Contract cap on one print line, in code points. */
const PRINT_LINE_MAX = 512;
/** Escaped bytes the echoed prints may take; the rest of the envelope is for the outputs themselves. */
const INLINE_PRINT_BYTES = 6 * 1024;

const WARN_LOST = 'source_output_lost: host printing was truncated before retention. Retained values remain readable; missing print bytes cannot be recovered from this artifact.';
const WARN_PRINTS = 'Inline prints were shortened to fit; the full retained lines are at pointer /prints in script-result.json.';
const WARN_UNREADABLE = 'Some outputs are not readable as text or JSON (listed under unreadable with a reason); they stay retained as-is and rerunning host code will not change them.';
const WARN_REST = 'Read the remaining details with aimo_read_artifact using the pointers and nextOffset above; do not rerun host code solely to recover retained output.';

/** Bytes a value costs once its JSON text is embedded in another JSON string (every quote and backslash doubles). */
const escapedSize = (value: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(value))) - 2;
const envelopeSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Cuts one print line to the contract cap, saying how much was cut, in code points so no pair is split. */
function boundPrint(line: string): { line: string; cut: boolean } {
  const chars = Array.from(line);
  if (chars.length <= PRINT_LINE_MAX) return { line, cut: false };
  const marker = (cut: number) => ` …[${cut} chars truncated]`;
  // Sized for the longest possible count, so the real marker can only be shorter and the line fits.
  const keep = PRINT_LINE_MAX - Array.from(marker(chars.length)).length;
  return { line: chars.slice(0, keep).join('') + marker(chars.length - keep), cut: true };
}

/** Script prints bounded per line (contract cap) and in total (escaped bytes), flagging any cut. */
function inlinePrints(lines: unknown[]): { prints: string[]; cut: boolean } {
  const strings = lines.filter((line): line is string => typeof line === 'string');
  const prints: string[] = [];
  let cut = strings.length > INLINE_PRINT_LINES, spent = 2;
  for (const raw of strings.slice(0, INLINE_PRINT_LINES)) {
    const bounded = boundPrint(raw);
    const cost = envelopeSize(bounded.line) + 1;
    if (spent + cost > INLINE_PRINT_BYTES) { cut = true; break; }
    prints.push(bounded.line); spent += cost; cut ||= bounded.cut;
  }
  return { prints, cut };
}
const native = (a: Artifact) => /\.(3dm|gh|ghx|glb|gltf|dwg|dxf|step|stp|iges|igs|obj|fbx|stl|zip)$/i.test(a.name);

/** Adds useful evidence to a model tool result without changing the authoritative execution receipt. */
export function projectExecutionContext(port: ArtifactContextPort, result: ExecutionResult): TaskInlineResult | undefined {
  if (!result.snapshot.artifactRefs.length) return undefined;
  const preferred = result.report?.dataArtifactRef;
  const refs = [...(preferred ? [preferred] : []), ...result.snapshot.artifactRefs]
    .filter((ref, index, all) => all.findIndex(item => key(item) === key(ref)) === index).slice(0, 32);
  if (preferred && !result.snapshot.artifactRefs.some(ref => key(ref) === key(preferred))) fail(409, 'execution_artifact_mismatch', 'validation', 'Report data is not among the execution outputs.');
  for (const ref of refs) port.authorize(ref);
  const artifacts = refs.map(ref => port.artifact(ref));
  for (const a of artifacts) if (a.sourceExecutionId !== result.snapshot.executionId) fail(409, 'execution_artifact_mismatch', 'validation', 'Inline evidence must originate from this execution.');
  const base: TaskInlineResult = { schemaVersion: 'aimo/task-result/v1', executionId: result.snapshot.executionId, status: 'partial', summary: '', prints: [], warnings: [], evidenceRefs: refs, imageRefs: [], omittedBytes: null, continuation: null };

  // Every retained text/JSON output, not just the first one.
  //
  // 🔴 This used to pick a single artifact and leave the rest as refs, so the model fetched
  // them one at a time. Measured on the F1 run: executions produced 2 or 3 artifacts each
  // (11 executions with 2, 5 with 3), and 10 of that run's 16 `aimo_read_artifact` calls were
  // plain data retrieval (e9fffc16, 2026-09-16). Sending the set costs the same prompt bytes
  // as the model fetching it — those bytes land in context either way — minus the turns.
  const textLike = artifacts.filter(a => !native(a)
    && (a.name === 'script-result.json' || a.kind === 'json' || a.mediaType === 'application/json' || a.mediaType.startsWith('text/')));
  const readable = textLike.filter(a => a.size <= 8 * 1024 * 1024);
  // Deterministic order: the report's own data first, then by name. Two runs with the same
  // outputs must produce the same projection, or a cached prompt prefix stops matching.
  const ordered = readable.sort((a, b) =>
    Number(preferred ? key(b) === key(preferred) : false) - Number(preferred ? key(a) === key(preferred) : false)
    || a.name.localeCompare(b.name, 'en'));

  if (ordered.length) {
    const cache = new Map<string, Buffer>();
    const cachedPort = { ...port, bytes: (read: ArtifactRef) => {
      const id = key(read); const hit = cache.get(id); if (hit) return hit;
      const loaded = port.bytes(read); cache.set(id, loaded); return loaded;
    } };
    const refOf = (a: Artifact): ArtifactRef => ({ artifactId: a.artifactId, version: a.version });

    // Prints first: they sit in the same envelope, so their size decides what the outputs get.
    let printsCut = false;
    const script = ordered.find(a => a.name === 'script-result.json');
    if (script) {
      try {
        const value = parseRetained<Record<string, unknown>>(decodeRetained(cachedPort.bytes(refOf(script))));
        // Prints are what a person reads first when a script misbehaves; leaving them only in
        // the artifact means one more turn to answer "what did it say".
        if (value && typeof value === 'object' && Array.isArray(value.prints)) ({ prints: base.prints, cut: printsCut } = inlinePrints(value.prints));
        if (value && typeof value === 'object' && value.printsTruncated === true) {
          base.status = 'source_output_lost'; base.omittedBytes = null;
          base.warnings.push(WARN_LOST);
        }
      } catch (error) {
        // An unreadable script result is reported with the other outputs below.
        if (!unreadableReason(error)) throw error;
      }
    }
    if (printsCut) base.warnings.push(WARN_PRINTS);

    // 🔴 The budget used to be counted in raw bytes, but the summary is a JSON string inside the
    // envelope: every quote in it is escaped, and dense JSON (many short strings) grew past the
    // contract's 32 KiB so the whole projection threw. Budget the escaped size, after reserving
    // the rest of the envelope with every warning it could still gain.
    const worst = { ...base, warnings: [...base.warnings, WARN_UNREADABLE, WARN_REST], summary: '' };
    const summaryBudget = Math.min(INLINE_RESULT_BYTES, CONTRACT_BYTES - envelopeSize(worst) - ENVELOPE_SLACK);

    const projected: { artifactRef: ArtifactRef; name: string; complete: boolean; packet: unknown }[] = [];
    const pending: { artifactRef: ArtifactRef; name: string; bytes: number }[] = [];
    const unreadable: { artifactRef: ArtifactRef; name: string; reason: string }[] = [];
    const set = { projection: 'execution_outputs', artifacts: projected, notRead: pending, unreadable };
    // What an output costs if it ends up listed rather than projected; reserved for every output
    // not yet visited, so a late one can always be deferred and never forces an earlier one out.
    const listed = (a: Artifact) => escapedSize({ artifactRef: refOf(a), name: a.name, bytes: a.size, reason: 'unsupported_media' }) + 1;
    for (const [index, a] of ordered.entries()) {
      const aRef = refOf(a);
      const later = ordered.slice(index + 1).reduce((sum, next) => sum + listed(next), 0);
      const wrapper = escapedSize({ artifactRef: aRef, name: a.name, complete: false, packet: null }) - 'null'.length + 1;
      // Each artifact gets what is still unspent, so a small first output does not shrink the
      // budget available to the next one.
      const share = summaryBudget - escapedSize(set) - later - wrapper;
      if (share < 512) { pending.push({ artifactRef: aRef, name: a.name, bytes: a.size }); continue; }
      try {
        const projection = readArtifactSlice(cachedPort, a, { pointer: '', limit: 32 }, share, Math.min(INLINE_ITEM_BYTES, share), { measure: escapedSize, textLimit: share });
        const packet = JSON.parse(projection.text!) as { complete: boolean };
        projected.push({ artifactRef: aRef, name: a.name, complete: packet.complete, packet });
      } catch (error) {
        // One output that does not fit or cannot be read is listed on its own; what was already
        // projected for the others is kept.
        if (error instanceof CloudError && error.error.code === 'artifact_slice_budget') { pending.push({ artifactRef: aRef, name: a.name, bytes: a.size }); continue; }
        const reason = unreadableReason(error);
        if (!reason) throw error;
        unreadable.push({ artifactRef: aRef, name: a.name, reason });
      }
    }
    if (unreadable.length) base.warnings.push(WARN_UNREADABLE);
    const settle = () => {
      const whole = projected.every(p => p.complete) && !pending.length && !unreadable.length;
      base.summary = JSON.stringify(set);
      base.warnings = base.warnings.filter(w => w !== WARN_REST);
      if (base.status !== 'source_output_lost') {
        base.status = whole ? 'complete' : 'partial';
        base.omittedBytes = whole ? 0 : null;
      }
      if (!whole) base.warnings.push(WARN_REST);
    };
    settle();
    // The budget above is exact, so this should never run; it keeps the contract bound a property
    // of this function rather than of the arithmetic, deferring the last projection if needed.
    while (envelopeSize(base) > CONTRACT_BYTES && projected.length) {
      const last = projected.pop()!;
      const source = ordered.find(a => key(a) === key(last.artifactRef))!;
      pending.unshift({ artifactRef: last.artifactRef, name: last.name, bytes: source.size });
      settle();
    }
    return assertContract<TaskInlineResult>('TaskInlineResult', base);
  }

  // Text-like output that exists but is too large for the bounded reader: say so, rather
  // than returning nothing and leaving the model to guess why there is no inline result.
  if (textLike.length) {
    base.summary = 'Retained output exceeds the bounded inline reader. Use retained partitions or artifact metadata.';
    base.warnings = ['inline_source_budget_exceeded'];
    return assertContract<TaskInlineResult>('TaskInlineResult', base);
  }

  const file = artifacts.find(native);
  if (file) {
    base.status = 'metadata_only'; base.summary = 'Native file metadata only; file availability does not establish geometry or visual acceptance.';
    base.nativeFile = { artifactRef: { artifactId: file.artifactId, version: file.version }, name: file.name, mediaType: file.mediaType, size: file.size, contentHash: file.contentHash };
    return assertContract<TaskInlineResult>('TaskInlineResult', base);
  }
  // Images retain the normal read/access-receipt path until direct image delivery is enabled.
  // Nothing readable and no native file means there is no evidence worth inlining; the
  // authoritative receipt already carries the refs.
  return undefined;
}
