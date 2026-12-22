// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DropdownMenu as Menu } from 'radix-ui';
import type { ComponentProps } from 'react';
import { Icon } from './icon.js';
import { cn } from './utils.js';

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuGroup = Menu.Group;
export const DropdownMenuRadioGroup = Menu.RadioGroup;

export function DropdownMenuContent({ className, sideOffset = 4, ...props }: ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content sideOffset={sideOffset} collisionPadding={10}
        className={cn('z-[1000] min-w-52 max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto rounded-xl border border-border bg-popover p-1.5 font-sans text-[13px] text-popover-foreground shadow-lg outline-none', className)} {...props} />
    </Menu.Portal>
  );
}

const item = 'relative flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-45';

export function DropdownMenuItem({ className, destructive, ...props }: ComponentProps<typeof Menu.Item> & { destructive?: boolean }) {
  return <Menu.Item className={cn(item, destructive && 'text-destructive data-highlighted:bg-destructive/10', className)} {...props} />;
}

export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof Menu.RadioItem>) {
  return (
    <Menu.RadioItem className={cn(item, 'pl-8', className)} {...props}>
      <span className="absolute left-2.5 flex size-4 items-center justify-center text-primary"><Menu.ItemIndicator><Icon name="check" size={16} /></Menu.ItemIndicator></span>
      {children}
    </Menu.RadioItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof Menu.Label>) {
  return <Menu.Label className={cn('px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground', className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn('-mx-1.5 my-1.5 h-px bg-border', className)} {...props} />;
}

/** The item's label; it truncates so a shortcut stays visible beside it. */
export function DropdownMenuItemText({ className, ...props }: ComponentProps<'span'>) {
  return <span className={cn('min-w-0 flex-1 truncate', className)} {...props} />;
}

export function DropdownMenuShortcut({ className, ...props }: ComponentProps<'kbd'>) {
  return <kbd aria-hidden className={cn('ml-auto pl-4 font-sans text-[11px] tracking-wide text-muted-foreground', className)} {...props} />;
}
