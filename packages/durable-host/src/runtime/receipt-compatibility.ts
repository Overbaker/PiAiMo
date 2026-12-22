import { isDeepStrictEqual } from 'node:util';
import type { ExecutionReceipt } from '@aimo/host-api';

export function compatibleReceipt(left: ExecutionReceipt, right: ExecutionReceipt): boolean {
  const identity = (receipt: ExecutionReceipt) => ({ ...receipt,
    artifacts: receipt.artifacts.map(({ readPath: _path, ...ref }) => ref),
  });
  return isDeepStrictEqual(identity(left), identity(right)) && left.artifacts.every((ref, index) => {
    const path = right.artifacts[index]?.readPath;
    return ref.readPath === undefined || path === undefined || ref.readPath === path;
  });
}
