// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { openScenarioProject, uploadThroughBrowser, projectArtifacts, authenticatedMutation, currentProjectId } from './workflow-helpers.js';

/** Minimal PDF with a real Unicode text layer; extraction uses the shipped pdfjs worker and CMaps. */
function briefPdf(): Buffer {
  const phrase = '容积率不大于 3.5', hex = [...phrase].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const stream = `BT /F1 16 Tf 20 150 Td <${hex}> Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>'];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('PDF text upload through local draft sync produces a constraint awaiting confirmation', async ({ page }) => {
  await openScenarioProject(page, 'PDF constraint brief');
  const pdf = await uploadThroughBrowser(page, 'constraint-brief.pdf', 'application/pdf', briefPdf());
  await expect(page.locator('.design-resource-card.kind-local').filter({ hasText: 'constraint-brief.pdf' })).toHaveCount(0);
  await expect.poll(async () => (await projectArtifacts(page)).find(artifact => artifact.name === 'constraint-brief.pdf.txt')).toBeTruthy();
  const sibling = (await projectArtifacts(page)).find(artifact => artifact.name === 'constraint-brief.pdf.txt')!;
  expect(sibling.mediaType).toBe('text/plain'); expect(sibling.parentRefs).toEqual([{ artifactId: pdf.artifactId, version: pdf.version }]);
  const ticket = await (await authenticatedMutation(page, `/api/v1/artifacts/${sibling.artifactId}/download-ticket`, 'POST', { version: sibling.version, purpose: 'download' })).json();
  const extracted = await (await page.request.get(ticket.downloadUrl)).text();
  expect(extracted).toBe('容积率不大于 3.5');
  const draft = page.locator('.design-anchor-card').filter({ hasText: '容积率 ≤ 3.5' });
  try {
    // Background rows do not steal the person's viewport; offscreen cards are virtualized.
    await expect(async () => {
      await page.keyboard.press('Shift+Digit1');
      await expect(draft).toContainText('AI 起草 · 待确认', { timeout: 2000 });
    }).toPass({ timeout: 30000, intervals: [500, 1000] });
  }
  catch (error) {
    const projectId = await currentProjectId(page), areas = await (await page.request.get(`/api/v1/projects/${projectId}/task-areas`)).json();
    const runs = await Promise.all((areas.areas ?? []).flatMap((area: any) => area.runRefs).map(async (runId: string) => ({ run: await (await page.request.get(`/api/v1/runs/${runId}`)).json(), diagnostics: await (await page.request.get(`/api/v1/runs/${runId}/diagnostics`)).json() })));
    console.log('PDF constraint diagnostics:', JSON.stringify({ extracted, areas, runs, artifacts: await projectArtifacts(page), anchorCards: await page.locator('.design-anchor-card').allTextContents(), cardTexts: await page.locator('.design-resource-card').allTextContents(), viewport: await page.locator('.react-flow__viewport').getAttribute('style') }));
    throw error;
  }
});
