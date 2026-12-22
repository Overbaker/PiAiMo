// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './utils.js';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
  {
    variants: {
      variant: {
        default: 'border-primary bg-primary text-primary-foreground hover:bg-primary/90',
        tonal: 'border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80',
        outline: 'border-border bg-card text-card-foreground hover:bg-accent',
        ghost: 'border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
        destructive: 'border-destructive bg-destructive text-destructive-foreground hover:bg-destructive/90',
        /** A full-width text action at the foot of a menu or popover. */
        menuAction: 'mt-1.5 w-full justify-start rounded-lg border-transparent bg-transparent text-primary hover:bg-accent',
      },
      size: {
        sm: 'h-6.5 px-2.5 text-xs',
        default: 'h-8 px-3.5 text-[13px]',
        icon: 'size-7 p-0',
      },
    },
    defaultVariants: { variant: 'outline', size: 'sm' },
  },
);

export function Button({ className, variant, size, asChild = false, type = 'button', ...props }: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  // A slotted child keeps its own element semantics, so it gets no button type.
  if (asChild) return <Slot.Root className={cn(buttonVariants({ variant, size }), className)} {...props} />;
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
