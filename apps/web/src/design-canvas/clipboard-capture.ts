// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, parseJson, type CapturePasteRequest, type CapturePasteResponse, type ViewCaptureRecord } from '@aimo/contracts/web';
import { captureHttp } from './host-capture.js';
import type { DesignCanvasController } from './controller.js';
import { hostCaptureText as text } from './host-capture.text.js';
import { uploadQueueFor } from './upload-queue.js';

export const MAX_CAPTURE_RECORD = 512 * 1024, MAX_CAPTURE_IMAGE = 8 * 1024 * 1024;

/** Decode only the inert attribute, never execute or insert clipboard HTML into the document. */
export function decodeCaptureRecord(encoded: string): ViewCaptureRecord | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || encoded.length > Math.ceil(MAX_CAPTURE_RECORD * 4 / 3)) return;
  try {
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const record = assertContract<ViewCaptureRecord>('ViewCaptureRecord', parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { maxBytes: MAX_CAPTURE_RECORD }));
    if (record.schemaVersion !== 'aimo/view-capture/v2' || !record.captureId || record.imageRef || record.view?.kind === 'page') return;
    return record;
  } catch { return; }
}
export interface ClipboardCapture { record: ViewCaptureRecord; image: Blob }
export function captureFromHtml(html: string, files: readonly File[], parse: (html: string) => Document = html => new DOMParser().parseFromString(html, 'text/html')): ClipboardCapture | undefined {
  if (!html || html.length > 13 * 1024 * 1024) return;
  const element = parse(html).querySelector('img[data-aimo-capture]');
  const record = decodeCaptureRecord(element?.getAttribute('data-aimo-capture') ?? '');
  if (!record) return;
  const file = files.find(file => file.type === 'image/png');
  if (file) return file.size <= MAX_CAPTURE_IMAGE ? { record, image: file } : undefined;
  const uri = element?.getAttribute('src') ?? '';
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(uri) || uri.length > Math.ceil(MAX_CAPTURE_IMAGE / 3) * 4 + 22) return;
  try {
    const bytes = Uint8Array.from(atob(uri.slice(22)), c => c.charCodeAt(0));
    if (bytes.length > MAX_CAPTURE_IMAGE) return;
    return { record, image: new Blob([bytes], { type: 'image/png' }) };
  } catch { return; }
}
export async function pasteCapture(controller: DesignCanvasController, capture: ClipboardCapture, areaId: string, position: { x: number; y: number }): Promise<CapturePasteResponse> {
  const area = controller.currentProjectArea(areaId);
  if (!area) throw new Error(text.pasteAreaUnavailable);
  controller.assertMutable(areaId);
  let receipt: CapturePasteResponse | undefined;
  const host = capture.record.host?.product ?? 'Rhino';
  // Publishes a Blob preview synchronously, before encoding, saving, or making any request.
  const result = await uploadQueueFor(controller).add(
    [new File([capture.image], text.captureFilename(host), { type: 'image/png' })], areaId, [position], async () => {
      if (!controller.currentProjectArea(areaId)) throw new Error(text.pasteAreaUnavailable);
      controller.assertMutable(areaId);
      if (controller.hasUnsavedAreaChanges(areaId)) {
        await controller.flush();
        if (controller.hasUnsavedAreaChanges(areaId)) throw new Error(controller.state.error ?? text.pasteSaveFailed);
      }
      if (!receipt) {
        const bytes = new Uint8Array(await capture.image.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        const input: CapturePasteRequest = { record: capture.record, imagePngBase64: btoa(binary), position };
        receipt = await captureHttp<CapturePasteResponse>(controller.api, `/api/v1/projects/${encodeURIComponent(area.projectId)}/areas/${encodeURIComponent(areaId)}/captures`, 'POST', input);
      }
      // Keep the receipt on a read failure: retry reconciliation without uploading again.
      await controller.acceptPastedCapture(receipt, capture.record, text.pasted(host, capture.record.selection.total));
    });
  if (result.failed) throw new Error(result.error ?? text.pasteFailed);
  return receipt!;
}
