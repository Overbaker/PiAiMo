// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { deflateSync } from 'node:zlib';

function pngCrc(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const kind = Buffer.from(type); const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(pngCrc(Buffer.concat([kind, data])));
  return Buffer.concat([length, kind, data, crc]);
}

/** Deterministic original 2D plan fixture; every download can be checked byte for byte. */
export function scenarioPng(version: 'reference' | 'revision-a' | 'revision-b' | 'drawing2d'): Buffer {
  const width = 480; const height = 320; const pixels = Buffer.alloc(height * (1 + width * 4));
  const accent = version === 'revision-b' ? [181, 104, 72] : version === 'drawing2d' ? [55, 125, 112] : [67, 113, 170];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (width * 4 + 1) + 1 + x * 4;
      const outer = x >= 35 && x < 445 && y >= 40 && y < 280;
      const walls = outer && (x < 39 || x >= 441 || y < 44 || y >= 276 || (x >= (version === 'revision-b' ? 245 : 215) && x < (version === 'revision-b' ? 249 : 219)));
      const courtyard = x > 65 && x < 170 && y > 85 && y < 230;
      const color = walls ? accent : courtyard ? [226, 237, 247] : [250, 251, 252];
      pixels[at] = color[0]!; pixels[at + 1] = color[1]!; pixels[at + 2] = color[2]!; pixels[at + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
}

export const unknownFileBytes = Buffer.from([0x41, 0x69, 0x4d, 0x6f, 0, 255, 17, 34, 51, 68, 85]);
