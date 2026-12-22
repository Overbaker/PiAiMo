// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { locationText } from './location.text.js';
import { assertContract } from '@aimo/contracts/web';
import type { DesignResourceLink } from '@aimo/contracts/web';
import { readWorkbenchLocation, workbenchUrl } from '../workbench-location.js';

/** Transport a domain link while preserving the existing login/project routing. */
export function canvasResourceUrl(base: string, link: DesignResourceLink): string {
  assertContract('DesignResourceLink', link);
  if (!link.boardId) throw new Error(locationText.missingBoard);
  const url = new URL(workbenchUrl(base, { projectId: link.projectId, boardId: link.boardId }));
  url.searchParams.delete('canvas');
  url.searchParams.set('canvasResource', JSON.stringify(link));
  return url.href;
}

/** Decode only. Authorization and existence must be checked by the resolver. */
export function readCanvasResourceUrl(value: string): DesignResourceLink | undefined {
  const url = new URL(value);
  const encoded = url.searchParams.getAll('canvasResource');
  if (!encoded.length) return undefined;
  if (encoded.length !== 1 || encoded[0]!.length > 16384) throw new Error(locationText.invalidLink);
  let link: DesignResourceLink;
  try { link = JSON.parse(encoded[0]!); assertContract('DesignResourceLink', link); }
  catch { throw new Error(locationText.invalidFormat); }
  const route = readWorkbenchLocation(url.hash);
  if (!route || route.projectId !== link.projectId || route.boardId !== link.boardId || route.cardId || route.runId) throw new Error(locationText.mismatch);
  return link;
}
