import { libraryScope as displayScope, type GrowthItem } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'

const colors = {
    global: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    project: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
    repository: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
    directory: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
    session: 'bg-teal-500/10 text-teal-700 dark:text-teal-300'
}

export { displayScope }

export function ScopeBadge({ item }: { item: GrowthItem }) {
    const { t } = useTranslation()
    const scope = displayScope(item)
    const recommended = item.state === 'pending' && item.recommendedScope
    return <span className={'shrink-0 rounded-md px-1.5 py-1 text-xs font-medium ' + colors[scope]}>
        {recommended && t(item.source === 'mcp' ? 'growth.scopeAssistant' : 'growth.scopeNightly') + ' · '}
        {t('growth.scope.' + scope)}
    </span>
}

const levels = ['all', 'global', 'project', 'directory', 'session'] as const
export type ScopeFilter = typeof levels[number]

export function ScopeFilters({ value, change }: { value: ScopeFilter; change: (scope: ScopeFilter) => void }) {
    const { t } = useTranslation()
    return <div role="group" aria-label={t('growth.scope')} className="flex flex-wrap gap-1">
        {levels.map(scope => <button key={scope} type="button" aria-pressed={value === scope}
            className="min-h-10 flex-1 rounded-lg px-1 text-sm whitespace-nowrap max-[420px]:px-0 max-[420px]:text-xs text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] aria-pressed:bg-[var(--app-secondary-bg)] aria-pressed:font-semibold aria-pressed:text-[var(--app-link)]"
            onClick={() => change(scope)}>{t('growth.filter.' + scope)}</button>)}
    </div>
}
