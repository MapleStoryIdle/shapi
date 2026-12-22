import type { ToolView } from '@/hooks/useToolView'
import { useState } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { button } from './FormControls'

// Counts and filtering share the same snapshot. Never refetch to switch a filter.
export function useStatusFilter<T extends string>(statuses: readonly T[], name: (status: T) => string,
    { colors, view }: { colors?: Record<T, string>; view?: ToolView } = {}) {
    const { t } = useTranslation()
    const [local, select] = useState<T>()
    const choice = view ? statuses.find(status => status === view.value?.status) : local
    const counts = new Map<T, number>()
    for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1)
    const selected = choice && counts.has(choice) ? choice : undefined
    if (!view && choice !== selected) select(selected)
    const option = (status: T | undefined, count: number) =>
        <button type="button" key={status ?? 'all'} aria-pressed={selected === status}
            className={button + ' px-2.5 text-[var(--app-hint)] max-sm:gap-1 max-sm:px-1.5 max-sm:text-[13px] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm'}
            onClick={() => view ? view.update({ status }) : select(status)}>
            {status && colors && <span aria-hidden className={'size-2 shrink-0 rounded-full ' + colors[status]} />}
            {status ? name(status) : t('statusFilter.all')}
            <span className="text-xs tabular-nums">{count}</span>
        </button>
    return {
        selected,
        controls: counts.size > 1 && <div role="group" aria-label={t('statusFilter.label')}
            className="flex min-w-0 flex-wrap gap-1 rounded-2xl bg-[var(--app-secondary-bg)] p-1">
            {option(undefined, statuses.length)}
            {Array.from(counts, ([status, count]) => option(status, count))}
        </div>
    }
}
