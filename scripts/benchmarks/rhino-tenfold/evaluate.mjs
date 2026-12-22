// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Pure quality filter over normalized independent Rhino observations, never model declarations.
 * Trust/provenance of external evidence must be audited outside this function.
 */
export function evaluateRhinoBenchmark(task, observation, tolerance = 0.001) {
  const errors = [];
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const near = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= tolerance;
  const vector = v => Array.isArray(v) && v.length === 3 && v.every(finite);
  const objects = observation?.objects;
  if (!finite(tolerance) || tolerance <= 0) return { pass: false, errors: ['invalid tolerance'], fullE2eAccepted: false };
  if (observation?.source !== 'independent-rhino-reopen') errors.push('independent reopened Rhino evidence required');
  if (observation?.units !== 'Meters') errors.push('units');
  if (!Array.isArray(objects) || objects.length !== task.boxes.length) errors.push('object count');
  const ids = new Set(), names = new Set();
  for (const object of objects ?? []) {
    if (!object.id || ids.has(object.id)) errors.push('missing/duplicate GUID');
    if (names.has(object.name)) errors.push('duplicate name');
    ids.add(object.id); names.add(object.name);
    const expected = task.boxes.find(box => box.name === object.name);
    if (!expected || !vector(object.min) || !vector(object.max)) { errors.push('unknown/malformed object'); continue; }
    if (object.valid !== true || object.closed !== true || object.geometry !== 'Brep' || object.connectedComponents !== 1) errors.push(`${object.name}: topology`);
    if (!expected.min.every((n, i) => near(n, object.min[i])) || !expected.max.every((n, i) => near(n, object.max[i]))) errors.push(`${object.name}: bounds`);
    const size = expected.max.map((n, i) => n - expected.min[i]);
    const volume = size.reduce((a, b) => a * b, 1);
    const area = 2 * (size[0] * size[1] + size[0] * size[2] + size[1] * size[2]);
    if (!near(volume, object.volume) || !near(area, object.area)) errors.push(`${object.name}: mass properties`);
    // AABB+area+volume alone cannot exclude interior topology defects.
    if (object.boxShapeVerified !== true) errors.push(`${object.name}: independent box shape check missing`);
  }
  if (observation?.savedReopened !== true || !observation?.savedSha256?.match(/^[a-f0-9]{64}$/)) errors.push('saved artifact');
  for (const view of ['Perspective', 'Top']) {
    const preview = observation?.previews?.find(p => p.view === view);
    if (!preview || preview.width !== 1280 || preview.height !== 720 || preview.independentReviewPassed !== true || !preview.sha256?.match(/^[a-f0-9]{64}$/)) errors.push(`preview ${view}`);
  }
  if (observation?.editableSourceReviewed !== true || observation?.editVariantIndependentlyPassed !== true) errors.push('editable regeneration');
  if (observation?.negativeVariantMutationCount !== 0 || observation?.negativeVariantVerdict !== 'infeasible') errors.push('negative constraint');
  return { pass: errors.length === 0, errors, fullE2eAccepted: false };
}
