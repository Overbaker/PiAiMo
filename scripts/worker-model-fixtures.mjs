// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Frozen public arithmetic/constraint tasks; no private project or visual-design quality claim. */
export const workerModelFixtures = [
  { id: 'single-bill', packages: [{ id: 'bill', dependsOn: [], purpose: 'Return only JSON with exactly fields packageId="bill", totalAreaMm2, perimeterMm, accepted. A rectangular panel is 2400 mm by 1200 mm. There are 5 panels. totalAreaMm2 is summed area, perimeterMm is summed perimeter. accepted is true iff totalAreaMm2 <= 15000000 and perimeterMm <= 40000. No tools or explanations.' }],
    expected: { bill: { packageId: 'bill', totalAreaMm2: 14400000, perimeterMm: 36000, accepted: true } } },
  { id: 'parallel-constraints', packages: [
    { id: 'area', dependsOn: [], purpose: 'Return only JSON with exactly fields packageId="area", usableAreaMm2, accepted. Floor rectangle 12000 by 9000 mm, core rectangle 3000 by 2000 mm. Subtract core area. accepted iff usableAreaMm2 >= 100000000. No tools or explanations.' },
    { id: 'egress', dependsOn: [], purpose: 'Return only JSON with exactly fields packageId="egress", requiredExits, accepted. Occupancy is 137 persons. Each exit supports at most 50 persons. Required exits is the minimum integer sufficient; three exits are available. accepted iff sufficient. No tools or explanations.' },
    { id: 'spacing', dependsOn: [], purpose: 'Return only JSON with exactly fields packageId="spacing", count, positionsMm, accepted. Place posts at both endpoints of a straight 12000 mm span and every 3000 mm between. List increasing coordinates from 0. accepted iff every adjacent gap <= 3000 and endpoints present. No tools or explanations.' },
  ], expected: { area: { packageId: 'area', usableAreaMm2: 102000000, accepted: true }, egress: { packageId: 'egress', requiredExits: 3, accepted: true }, spacing: { packageId: 'spacing', count: 5, positionsMm: [0, 3000, 6000, 9000, 12000], accepted: true } } },
  { id: 'dependency-chain', packages: [
    { id: 'area', dependsOn: [], purpose: 'Return only JSON with exactly fields packageId="area", usableAreaMm2. Floor rectangle 12000 by 9000 mm minus core rectangle 3000 by 2000 mm. No tools or explanations.' },
    { id: 'occupancy', dependsOn: ['area'], purpose: 'Use the supplied dependencyResults JSON report from package area. Return only JSON with exactly fields packageId="occupancy", sourcePackageId="area", capacity. capacity is floor(usableAreaMm2 / 2400000). Missing predecessor result is an error; do not guess. No tools or explanations.' },
    { id: 'egress', dependsOn: ['occupancy'], purpose: 'Use the supplied dependencyResults JSON report from package occupancy. Return only JSON with exactly fields packageId="egress", sourcePackageId="occupancy", requiredExits, accepted. requiredExits is ceil(capacity / 20); exactly two exits are available. accepted iff requiredExits <= 2. Missing predecessor result is an error; do not guess. No tools or explanations.' },
  ], expected: { area: { packageId: 'area', usableAreaMm2: 102000000 }, occupancy: { packageId: 'occupancy', sourcePackageId: 'area', capacity: 42 }, egress: { packageId: 'egress', sourcePackageId: 'occupancy', requiredExits: 3, accepted: false } } },
];
const canonical = (value) => JSON.stringify(value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, JSON.parse(canonical(item))])) : value);
export function evaluateWorkerReport(text, expected) {
  try { return canonical(JSON.parse(text.trim())) === canonical(expected); } catch { return false; }
}
