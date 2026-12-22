// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Tooltip as Primitive } from 'radix-ui';
import type { ReactNode } from 'react';

export const TooltipProvider = Primitive.Provider;

/** A hover and focus hint for an icon-only control; the control keeps its own accessible name. */
export function Tooltip({ content, children }: { content: ReactNode; children?: ReactNode }) {
  return (
    <Primitive.Root delayDuration={400}>
      <Primitive.Trigger asChild>{children}</Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content sideOffset={6} collisionPadding={8} className="z-[1100] rounded-md bg-(--md-sys-color-inverse-surface) px-2 py-1 font-sans text-[11px] text-(--md-sys-color-inverse-on-surface) shadow-md">{content}</Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
