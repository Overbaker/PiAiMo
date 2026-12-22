// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Slider as Primitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from './utils.js';

export function Slider({ className, 'aria-label': label, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root className={cn('relative flex h-5 w-full touch-none select-none items-center data-disabled:opacity-45', className)} {...props}>
      <Primitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-muted"><Primitive.Range className="absolute h-full bg-primary" /></Primitive.Track>
      <Primitive.Thumb aria-label={label} className="block size-3.5 rounded-full border-2 border-primary bg-card shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
    </Primitive.Root>
  );
}
