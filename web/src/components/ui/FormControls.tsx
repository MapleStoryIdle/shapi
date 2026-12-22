import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

// Keep native input semantics (including mobile pickers and browser validation).
export const field = 'ios-form-control block min-h-11 w-full min-w-0 max-w-full px-3 py-2 text-base font-normal'
export const action = 'inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center gap-1.5 rounded-[var(--app-radius-control)] px-3 text-sm font-medium motion-safe:transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--app-link)] enabled:cursor-pointer enabled:active:opacity-75 disabled:cursor-not-allowed disabled:opacity-45'
export const button = action + ' enabled:hover:bg-[var(--app-subtle-bg)]'
export const linkButton = button + ' text-[var(--app-link)]'
export const primary = action + ' bg-[var(--app-button)] text-[var(--app-button-text)] enabled:hover:brightness-95'

export function FormSelect({ className, ...props }: ComponentProps<'select'>) {
    return <span className="relative block w-full min-w-0">
        <select {...props} className={cn(field, 'min-h-11! truncate appearance-none pr-10 enabled:cursor-pointer', className)} />
        <ChevronDown size={17} aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--app-hint)]" />
    </span>
}
