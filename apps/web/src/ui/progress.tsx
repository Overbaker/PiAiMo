// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Progress as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from './utils.js';

export function Progress({ className, value, max = 100, ...props }: ComponentProps<typeof Primitive.Root>) {
  const ratio = value === null || value === undefined ? 0 : Math.min(1, Math.max(0, value / max));
  return (
    <Primitive.Root value={value} max={max} className={cn('relative h-1 w-full overflow-hidden rounded-full bg-muted', className)} {...props}>
      <Primitive.Indicator className="h-full bg-primary transition-transform duration-300" style={{ transform: `translateX(-${100 - ratio * 100}%)` }} />
    </Primitive.Root>
  );
}
