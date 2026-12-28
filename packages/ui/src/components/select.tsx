'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/utils.js';
import { Select as SelectPrimitive } from 'radix-ui';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  /** How deep it is in a tree, from 0: deeper ones start further right. */
  readonly depth?: number;
}

export interface SelectProps {
  id?: string;
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  'aria-invalid'?: true | undefined;
  'aria-describedby'?: string | undefined;
}

/** To Radix an empty value means nothing is chosen. Here it is a choice like any, so none is empty. */
const PREFIX = '=';

/**
 * One choice from a list, drawn by us and not by the browser (#747). A label's `htmlFor` names it.
 * It sends nothing with a form by itself, but the form hears the `change` as of any field.
 */
export function Select({
  value,
  options,
  onValueChange,
  disabled,
  className,
  ...trigger
}: SelectProps) {
  return (
    <SelectPrimitive.Root
      value={PREFIX + value}
      onValueChange={(chosen) => {
        onValueChange(chosen.slice(PREFIX.length));
      }}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        data-slot="select-trigger"
        className={cn(
          'flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 text-left text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm',
          className,
        )}
        {...trigger}
      >
        <span className="truncate">
          {/* Given here too: Radix finds it in the list only once the page has loaded. */}
          <SelectPrimitive.Value>
            {options.find((option) => option.value === value)?.label}
          </SelectPrimitive.Value>
        </span>
        <Icon className="size-4 shrink-0 text-muted-foreground">
          <path d="m6 9 6 6 6-6" />
        </Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          data-slot="select-content"
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 max-h-(--radix-select-content-available-height) max-w-(--radix-select-content-available-width) min-w-(--radix-select-trigger-width) overflow-hidden rounded-lg border border-foreground bg-popover text-popover-foreground shadow-lg"
        >
          <SelectPrimitive.ScrollUpButton className="flex h-6 items-center justify-center">
            <Icon className="size-4">
              <path d="m18 15-6-6-6 6" />
            </Icon>
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="p-1">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={PREFIX + option.value}
                data-slot="select-item"
                className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-md py-1.5 pr-2.5 text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground md:min-h-9 md:text-sm"
                style={{ paddingLeft: `${String(0.625 + (option.depth ?? 0))}rem` }}
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator>
                  <Icon className="size-4 text-primary">
                    <path d="M20 6 9 17l-5-5" />
                  </Icon>
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="flex h-6 items-center justify-center">
            <Icon className="size-4">
              <path d="m6 9 6 6 6-6" />
            </Icon>
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

/* lucide's icons, drawn here: @shop/ui does not depend on lucide-react. */
function Icon({ className, children }: { className: string; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}
