// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { deflateSync } from 'node:zlib';

export function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

export const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
export function pngHeader(width = 1, height = 1): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width); data.writeUInt32BE(height, 4);
  data[8] = 8; data[9] = 6;
  return pngChunk('IHDR', data);
}
export const pngData = pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255])));
export const pngEnd = pngChunk('IEND', Buffer.alloc(0));
/** A real 1x1 RGBA PNG; optional valid ancillary text exercises large/re-encoded inputs. */
export function capturePng(comment?: Buffer): Buffer {
  return Buffer.concat([pngSignature, pngHeader(), ...(comment ? [pngChunk('tEXt', Buffer.concat([Buffer.from('Comment\0'), comment]))] : []), pngData, pngEnd]);
}
