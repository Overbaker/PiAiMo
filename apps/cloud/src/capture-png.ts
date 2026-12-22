// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { fail } from './store.js';

export const MAX_CAPTURE_PNG_BYTES = 8 * 1024 * 1024;
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

/** Bounded PNG container validation. IDAT is not decompressed or decoded. */
export function validateCapturePng(bytes: Buffer, status = 400): void {
  const invalid = (): never => fail(status, 'capture_image_invalid', 'validation', 'Send a complete PNG no larger than 8 MiB with dimensions in 1..4096.');
  if (bytes.length > MAX_CAPTURE_PNG_BYTES || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') invalid();
  let offset = 8, color = -1, depth = 0, palette = false, dataBytes = 0, dataStarted = false, dataEnded = false;
  while (offset < bytes.length) {
    if (bytes.length - offset < 12) invalid();
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) invalid();
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) invalid();
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end - 4; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]!) & 255]!;
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(end - 4)) invalid();
    if (offset === 8 && type !== 'IHDR') invalid();
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) invalid();
      const width = bytes.readUInt32BE(offset + 8), height = bytes.readUInt32BE(offset + 12);
      if (width < 1 || width > 4096 || height < 1 || height > 4096) invalid();
      depth = bytes[offset + 16]!; color = bytes[offset + 17]!;
      const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!depths[color]?.includes(depth) || bytes[offset + 18] !== 0 || bytes[offset + 19] !== 0 || bytes[offset + 20]! > 1) invalid();
    } else if (type === 'PLTE') {
      if (palette || dataStarted || color === 0 || color === 4 || !length || length % 3 || length > 768 || color === 3 && length / 3 > 2 ** depth) invalid();
      palette = true;
    } else if (type === 'IDAT') {
      if (dataEnded || color === 3 && !palette) invalid();
      dataStarted = true; dataBytes += length;
    } else if (type === 'IEND') {
      if (length !== 0 || !dataBytes || end !== bytes.length) invalid();
      return;
    } else if (type[0] === type[0]!.toUpperCase()) invalid(); // Unknown critical chunk.
    if (dataStarted && type !== 'IDAT') dataEnded = true;
    offset = end;
  }
  invalid(); // IEND is mandatory, including for a signature-only input.
}
