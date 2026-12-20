import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from '@/lib/use-translation'
import { countDownMonitors } from '@/monitoring/presentation'
import type { Monitor } from '@hapi/protocol/monitoring'

export function MonitorBadge({ count }: { count: number }) {
    const { t } = useTranslation()
    if (!count) return null
    return <span className="min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[11px] font-semibold leading-[18px] text-white">
        <span aria-hidden>{count}</span><span className="sr-only">{t('features.down', { count })}</span>
    </span>
}

export function AutomationTabs({ active, monitors }: {
    active: 'schedules' | 'rules' | 'monitors'
    monitors: readonly Monitor[]
}) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    return <nav aria-label={t('automation.title')} className="mx-auto w-full max-w-3xl px-4 py-3">
        <div className="flex rounded-[14px] bg-[var(--app-subtle-bg)] p-1">
            {(['schedules', 'rules', 'monitors'] as const).map(tab => <button key={tab} type="button"
                className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[11px] text-sm font-medium text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm"
                aria-pressed={tab === active}
                onClick={() => {
                    if (tab !== active) void navigate({
                        to: tab === 'rules' ? '/event-rules' : tab === 'monitors' ? '/monitors' : '/automations',
                        replace: true,
                        state: true
                    })
                }}>
                {t(tab === 'rules' ? 'rules.title' : tab === 'monitors' ? 'monitors.title' : 'session.action.schedules')}
                {tab === 'monitors' && <MonitorBadge count={countDownMonitors(monitors)} />}
            </button>)}
        </div>
    </nav>
}
