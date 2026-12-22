// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Readable, Writable } from 'node:stream';
export const RPC_FRAME_LIMIT = 3 * 1024 * 1024;
export function readFrames(input: Readable, onLine: (line: string) => void, fail: () => void, end: () => void = () => {}): void {
  let parts: Buffer[] = []; let size = 0; let closed = false;
  const finish = () => { if (closed) return; closed = true; if (size) fail(); else end(); };
  input.on('data', (chunk: Buffer) => {
    if (closed) return;
    try {
      let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf(10, offset); const stop = newline < 0 ? chunk.length : newline;
        const length = stop - offset;
        if (size + length + 1 > RPC_FRAME_LIMIT) throw new Error('worker_frame_too_large');
        parts.push(Buffer.from(chunk.subarray(offset, stop))); size += length;
        if (newline < 0) break;
        const line = Buffer.concat(parts, size).toString('utf8'); parts = []; size = 0;
        onLine(line); offset = newline + 1;
      }
    } catch { closed = true; fail(); }
  });
  input.once('end', finish); input.once('close', finish);
  input.once('error', () => { if (!closed) { closed = true; fail(); } });
}
export function writeFrame(output: Writable, frame: unknown): void { writeLine(output, JSON.stringify(frame)); }
export function writeLine(output: Writable, line: string): void {
  const text = line + '\n';
  if (Buffer.byteLength(text) > RPC_FRAME_LIMIT || output.destroyed || output.writableEnded || output.writableLength > RPC_FRAME_LIMIT * 2) throw new Error('worker_channel_unavailable');
  output.write(text);
}
