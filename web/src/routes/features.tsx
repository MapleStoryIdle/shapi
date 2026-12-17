import { useContext, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, Search, Settings, SquarePen } from 'lucide-react'
import { featureGroups, SessionShortcutSettings, settingsEntry, useShortcuts, type FeatureEntry } from '@/components/SessionShortcuts'
import { PipelineShortcut } from '@/components/PipelineShortcut'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'
import { BriefUnread } from '@/components/workbench/useBrief'
import { useMonitors } from '@/hooks/queries/useMonitors'
import { useSessions } from '@/hooks/queries/useSessions'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { countDownMonitors } from '@/monitoring/presentation'
import { MonitorBadge } from '@/components/AutomationTabs'

const keywords: Partial<Record<FeatureEntry['id'], string>> = {
    automations: '计划 模板 执行 cron schedule',
    monitors: '监控 告警 异常 webhook monitor alert',
    browse: '文件 工作区 workspace files',
    pipelines: '构建 部署 ci cd',
    data: '表格 csv json',
    mfa: '验证码 totp',
    plugins: 'OpenViking Jev Bark 通知 代码浏览器 notifications viewer'
}

function ProjectPipelines({ close }: { close: () => void }) {
    const { api } = useAppContext()
    const { sessions } = useSessions(api)
    const navigate = useNavigate()
    return <PipelineShortcut api={api} sessions={sessions} current={null} close={close}
        goToChat={sessionId => void navigate({ to: '/sessions/$sessionId', params: { sessionId } })} />
}

export default function FeaturesPage() {
    const { t } = useTranslation()
    const { api } = useAppContext()
    const navigate = useNavigate()
    const goBack = useAppGoBack()
    const unread = useContext(BriefUnread)
    const newPinned = useShortcuts().some(entry => entry.id === 'new')
    const { monitors } = useMonitors(api)
    const down = countDownMonitors(monitors)
    const [query, setQuery] = useState('')
    const [pipelines, setPipelines] = useState(false)
    const filter = query.trim().toLowerCase()
    function open(item: FeatureEntry) {
        if (item.id === 'pipelines') setPipelines(true)
        else void navigate({ to: item.to, state: { featureOrigin: '/features' } })
    }
    const showShortcuts = !filter || t('features.shortcuts').toLowerCase().includes(filter)
    const results = filter ? [...featureGroups, { title: 'settings.title', items: [settingsEntry] }]
        .flatMap(group => group.items.map(item => ({ item, group: group.title })))
        .filter(({ item, group }) => [t(group), t(item.label), item.id, keywords[item.id]]
            .join(' ').toLowerCase().includes(filter)) : []
    const badge = (item: FeatureEntry) => item.id === 'monitors' ? <MonitorBadge count={down} />
        : item.id === 'daily' && unread ? <span className="absolute right-0 top-0 size-2 rounded-full bg-red-500" /> : null
    return <>
        <SessionDetailHeader title={<h1 className="text-lg">{t('features.title')}</h1>} onBack={goBack}
            actions={<>
                {!newPinned && <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)]"
                    aria-label={t('sessions.new')} title={t('sessions.new')} onClick={() => void navigate({ to: '/sessions/new' })}>
                    <SquarePen size={20} aria-hidden />
                </button>}
                <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)]"
                    aria-label={t('settings.title')} onClick={() => open(settingsEntry)}><Settings size={20} aria-hidden /></button>
            </>} />
        <main className="app-scroll-y min-h-0 flex-1 bg-[var(--app-bg)] text-[var(--app-fg)]">
            <div className="mx-auto max-w-[640px] px-4 pt-3 pb-[max(2rem,var(--app-safe-area-bottom))]">
                <label className="flex h-11 items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] px-3 focus-within:ring-2 focus-within:ring-[var(--app-link)]">
                    <Search className="shrink-0 text-[var(--app-hint)]" size={18} aria-hidden />
                    <input type="search" value={query} onChange={event => setQuery(event.target.value)}
                        className="w-full bg-transparent text-base outline-none placeholder:text-[var(--app-hint)]"
                        placeholder={t('features.search')} aria-label={t('features.search')} />
                </label>
                {filter ? <div className="pt-2">
                    {!results.length && !showShortcuts && <p role="status" className="py-12 text-center text-sm text-[var(--app-hint)]">{t('features.empty')}</p>}
                    {results.map(({ item, group }) => <button key={item.id} type="button" onClick={() => open(item)}
                        className="flex min-h-14 w-full items-center gap-3 border-b border-[var(--app-divider)] text-left text-[15px] hover:bg-[var(--app-subtle-bg)]">
                        <span className="relative text-[var(--app-link)]"><item.icon size={20} aria-hidden />{item.id === 'daily' && badge(item)}</span>
                        {t(item.label)}{item.id === 'monitors' && badge(item)}
                        <span className="ml-auto text-xs text-[var(--app-hint)]">{group !== item.label && t(group)}</span>
                        <ChevronRight className="text-[var(--app-hint)]" size={16} aria-hidden />
                    </button>)}
                </div> : <>
                    {featureGroups.map(group => <section key={group.title} className="mt-6">
                        <h2 className="mb-3 font-semibold">{t(group.title)}</h2>
                        {group.title === 'automation.title' ? (
                            <div className="flex items-center divide-x divide-[var(--app-divider)] rounded-2xl bg-[color-mix(in_srgb,var(--app-link)_8%,transparent)] py-3">
                                {group.items.map(item => <button key={item.id} type="button" onClick={() => open(item)}
                                    className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 px-1 text-sm font-medium hover:text-[var(--app-link)]">
                                    <item.icon className="shrink-0 text-[var(--app-link)]" size={22} aria-hidden />
                                    {t(item.label)}{badge(item)}
                                </button>)}
                            </div>
                        ) : (
                            <div className={`-mx-2 grid grid-cols-4 ${group.title === 'features.project'
                                ? 'text-teal-700 dark:text-teal-300' : group.title === 'features.tools'
                                    ? 'text-violet-600 dark:text-violet-300' : 'text-[var(--app-link)]'}`}>
                                {group.items.map(item => <button key={item.id} type="button" onClick={() => open(item)}
                                    className="flex min-w-0 flex-col items-center gap-2 rounded-xl px-0.5 py-1 hover:bg-[var(--app-subtle-bg)] active:opacity-65">
                                    <span className="relative grid size-11 place-items-center rounded-[14px] bg-current/10">
                                        <item.icon size={23} strokeWidth={1.8} aria-hidden />{badge(item)}
                                    </span>
                                    <span className="text-center text-sm leading-tight text-[var(--app-fg)] [overflow-wrap:anywhere]">{t(item.label)}</span>
                                </button>)}
                            </div>
                        )}
                    </section>)}
                </>}
                {showShortcuts && <div className="-mx-3 mt-6 border-t border-[var(--app-divider)] pt-2">
                    <SessionShortcutSettings home />
                </div>}
            </div>
        </main>
        {pipelines && <ProjectPipelines close={() => setPipelines(false)} />}
    </>
}
