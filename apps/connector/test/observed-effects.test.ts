// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertContract, assertResponse } from '@aimo/contracts';
import { captureEvidence, reportSummary } from '../src/reports.js';
import { submit, success } from './helpers.js';

// aimo-continuation-integrity 4.4/4.6: observed code-run effects pass through, older payloads stay valid,
// and blank captures surface as report-level evidence warnings.

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString('base64');
const legacyEffects = (created: string[] = []) => ({ CreatedCount: created.length, DeletedCount: 0, CreatedIds: created, DeletedIds: [], CreatedIdsTruncated: false, DeletedIdsTruncated: false });

test('observed effect fields from a new host survive the connector projection', async () => {
  const input = await submit();
  const created = [randomUUID(), randomUUID()];
  const modified = randomUUID();
  const raw = {
    ...success(randomUUID()), Status: 'Failed', Success: false, ErrorCode: 'RuntimeFailed', ErrorDetail: 'boom', CompileSucceeded: true,
    Effects: { ...legacyEffects(created), ModifiedCount: 1, ModifiedIds: [modified], ModifiedIdsTruncated: false, RolledBack: false, UndoRecordComplete: true,
      ObservedKinds: ['objects.add', 'objects.delete', 'objects.replace', 'objects.attributes'], UnobservedKinds: ['layers', 'views'], CountsReliable: true, Attribution: 'document_window' },
  };
  const report = reportSummary(input, raw);
  assert.deepEqual(report.effects, {
    createdCount: 2, deletedCount: 0, createdIds: created, deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false,
    modifiedCount: 1, modifiedIds: [modified], modifiedIdsTruncated: false, rolledBack: false, undoRecordComplete: true,
    observedKinds: ['objects.add', 'objects.delete', 'objects.replace', 'objects.attributes'], unobservedKinds: ['layers', 'views'],
    countsReliable: true, attribution: 'document_window',
  });
  assert.deepEqual(report.warnings, [], 'unobserved layers/views alone are not an object-effect warning');
});

test('rollback is reported as a fact of the execution, not inferred from counts', async () => {
  const input = await submit();
  const raw = { ...success(randomUUID()), Status: 'Failed', Success: false, ErrorCode: 'RuntimeFailed', CompileSucceeded: true,
    Effects: { ...legacyEffects(), ModifiedCount: 0, ModifiedIds: [], ModifiedIdsTruncated: false, RolledBack: true, UndoRecordComplete: true, ObservedKinds: ['objects.add'], UnobservedKinds: [] } };
  const report = reportSummary(input, raw);
  assert.equal(report.effects!.rolledBack, true);
  assert.equal(report.effects!.createdCount, 0);
});

test('older host payloads keep the original shape and stay valid (mixed versions)', async () => {
  const input = await submit();
  const created = [randomUUID()];
  const report = reportSummary(input, { ...success(randomUUID()), Effects: legacyEffects(created) });
  assert.deepEqual(Object.keys(report.effects!).sort(), ['createdCount', 'createdIds', 'createdIdsTruncated', 'deletedCount', 'deletedIds', 'deletedIdsTruncated']);
  assert.equal('captureValidity' in report, false);
  // A snapshot EffectSet from a host that writes observed fields as explicit null keeps the old shape too.
  const nulls = reportSummary(input, { ...success(randomUUID()), Effects: { ...legacyEffects(), ModifiedCount: null, RolledBack: null, ObservedKinds: null } });
  assert.deepEqual(Object.keys(nulls.effects!).sort(), ['createdCount', 'createdIds', 'createdIdsTruncated', 'deletedCount', 'deletedIds', 'deletedIdsTruncated']);
  // No effects at all stays unknown (null), never an empty set.
  assert.equal(reportSummary(input, success(randomUUID())).effects, null);
  // An older consumer schema still accepts the old six-field summary; a newer one accepts the extension.
  assertContract('EffectSummary', report.effects);
  assertResponse('ReportSummary', { ...report, effects: { ...report.effects!, modifiedCount: 0, observedKinds: ['objects.add'] } });
});

test('unobserved object kinds make counts unreliable, never a lower bound or a silent zero', async () => {
  const input = await submit();
  // Counterexample: the add was seen, the rollback delete was not — created 1 while the true net is 0.
  const report = reportSummary(input, { ...success(randomUUID()),
    Effects: { ...legacyEffects([randomUUID()]), ModifiedCount: 0, ModifiedIds: [], ModifiedIdsTruncated: false, RolledBack: true, UndoRecordComplete: true,
      ObservedKinds: ['objects.add', 'objects.replace', 'objects.attributes'], UnobservedKinds: ['objects.delete', 'layers', 'views'], CountsReliable: false, Attribution: 'document_window' } });
  assert.equal(report.effects!.countsReliable, false);
  assert.equal(report.warnings.length, 1);
  assert.match(report.warnings[0]!, /objects\.delete.*unreliable/);
  assert.match(report.warnings[0]!, /not lower bounds/);
  // A handler failure with no kind list still marks the counts unreliable.
  const failed = reportSummary(input, { ...success(randomUUID()), Effects: { ...legacyEffects(), CountsReliable: false } });
  assert.match(failed.warnings[0]!, /unreliable/);
  // Fully observed: no warning.
  const reliable = reportSummary(input, { ...success(randomUUID()), Effects: { ...legacyEffects(), CountsReliable: true, Attribution: 'document_window', ObservedKinds: ['objects.add', 'objects.delete', 'objects.replace', 'objects.attributes'], UnobservedKinds: [] } });
  assert.deepEqual(reliable.warnings, []);
  assert.equal(reliable.effects!.attribution, 'document_window');
});

test('malformed observed fields are rejected rather than silently dropped', async () => {
  const input = await submit();
  for (const bad of [{ ModifiedCount: -1 }, { RolledBack: 'yes' }, { ObservedKinds: ['Objects Add'] }, { ModifiedIds: ['not-a-uuid'] }, { CountsReliable: 'no' }, { Attribution: 'script' }]) {
    assert.throws(() => reportSummary(input, { ...success(randomUUID()), Effects: { ...legacyEffects(), ...bad } }), undefined, JSON.stringify(bad));
  }
});

test('a blank capture is reported as invalid_blank with a report-level warning', async () => {
  const input = await submit();
  const raw = { ...success(randomUUID()), Payload: { PngBase64: png, Width: 1, Height: 1, Blank: true, CaptureValidity: 'invalid_blank', DetectorVersion: 'preview-blankness/1', Note: 'background only' } };
  const report = reportSummary(input, raw);
  assert.equal(report.success, true, 'a blank capture keeps its successful execution record');
  assert.equal(report.captureValidity, 'invalid_blank');
  assert.equal(report.captureDetectorVersion, 'preview-blankness/1');
  assert.equal(report.warnings.length, 1);
  assert.match(report.warnings[0]!, /blank.*cannot pass a visual review/);
});

test('capture classification: valid, unknown for older hosts, and worst-of across captures', () => {
  assert.equal(captureEvidence({ Payload: { PngBase64: png, CaptureValidity: 'valid', DetectorVersion: 'preview-blankness/1' } })!.validity, 'valid');
  assert.equal(captureEvidence({ Payload: { PngBase64: png, Width: 1 } })!.validity, 'unknown', 'no classification is unknown, never valid');
  assert.equal(captureEvidence({ Payload: { PngBase64: png, CaptureValidity: 'looks fine' } })!.validity, 'unknown');
  assert.equal(captureEvidence({ Payload: { Width: 1 } }), null, 'no capture, no classification');
  const mixed = captureEvidence({ Reports: [{ Payload: { PngBase64: png, CaptureValidity: 'valid' } }, { Payload: { PngBase64: png, CaptureValidity: 'invalid_blank' } }, { Payload: { PngBase64: png } }] })!;
  assert.equal(mixed.validity, 'invalid_blank');
  assert.equal(mixed.blank, 1);
});

test('a capture from an older host carries unknown validity and no blank warning', async () => {
  const input = await submit();
  const report = reportSummary(input, { ...success(randomUUID()), Payload: { PngBase64: png, Width: 1, Height: 1 } });
  assert.equal(report.captureValidity, 'unknown');
  assert.equal('captureDetectorVersion' in report, false);
  assert.deepEqual(report.warnings, []);
});
