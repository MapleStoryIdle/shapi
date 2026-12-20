import { useContext, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, ChevronRight, LayoutGrid, Plus, Search, Settings, SlidersHorizontal, SquarePen, Star, X } from 'lucide-react'
import { featureGroups, featureTarget, SessionShortcutSettings, settingsEntry, useShortcuts, type Shortcut } from '@/components/SessionShortcuts'
import { PipelineShortcut } from '@/components/PipelineShortcut'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'
import { BriefUnread } from '@/components/workbench/useBrief'
import { useMonitors } from '@/hooks/queries/useMonitors'
import { useSessions } from '@/hooks/queries/useSessions'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { countDownMonitors } from '@/monitoring/presentation'
import { anyMatch, searchSettings } from './settings/search'
import { MonitorBadge } from '@/components/AutomationTabs'

const keywords: Partial<Record<Shortcut['id'], string>> = {
    projects: 'PM 管理 团队 需求 测试 用例 Bug webhook',
    tasks: '任务批次 AI task',
    resources: '休眠 睡眠 内存 sleep memory CPU',
    runner: '设备 机器 安装 machine install',
    library: '常用提示词 prompt library',
    prediction: '预写 prediction',
    credentials: '凭证 密钥 password token',
    database: '连接 查询 sql db',
    zentao: 'bug 禅道',
    growth: '项目记忆 学习 经验 习惯 夜间 memory learning',
    automations: '计划 模板 执行 cron schedule',
    rules: '工作台 失败 完成 通知 event trigger rule',
    monitors: '监控 告警 异常 webhook monitor alert',
    browse: '文件 工作区 workspace files',
    pipelines: '构建 部署 ci cd',
    data: '表格 csv json',
    mfa: '验证码 totp',
    plugins: 'OpenViking Bark 通知 代码浏览器 notifications viewer',
    capabilities: '统一能力 入口 registry tools capability'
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
    const favorites = useShortcuts()
    const { monitors } = useMonitors(api)
    const down = countDownMonitors(monitors)
    const [query, setQuery] = useState('')
    const [pipelines, setPipelines] = useState(false)
    const [category, setCategory] = useState<string>()
    const [expanded, setExpanded] = useState<string[]>([])
    const filter = query.trim().toLowerCase()
    function open(item: Shortcut) {
        if (item.id === 'new') return void navigate({ to: '/sessions/new' })
        if (item.id === 'refresh') return void navigate({ to: '/sessions', state: { launch: 'refresh' } })
        if (item.id === 'pipelines') return setPipelines(true)
        void navigate(featureTarget(item, '/features'))
    }
    const filters = filter.split(/\s+/)
    const matches = (text: string) => filters.every(term => text.toLowerCase().includes(term))
    const showEditor = matches(t('features.shortcuts') + ' ' + t('features.favorites'))
    const results = filter ? featureGroups.flatMap(group => group.items.map(item => ({ item, group: group.title })))
        .filter(({ item, group }) => matches([t(group), t(item.label), item.id, keywords[item.id]].join(' '))) : []
    const settings = filter ? searchSettings(filter, t) : null
    const showSettings = settings && !results.some(({ item }) => item.to === '/settings')
        && anyMatch(settings.chat, settings.sessions, settings.display, settings.assistant, settings.services,
            settings.devices, settings.security, settings.about)
    const badge = (item: Shortcut) => item.id === 'monitors' && down > 0
        ? <span className="absolute -right-1 -top-1 flex"><MonitorBadge count={down} /></span>
        : item.id === 'daily' && unread ? <span className="absolute right-0 top-0 size-2 rounded-full bg-red-500" /> : null
    const tile = (item: Shortcut) => (
        <button key={item.id} type="button" onClick={() => open(item)}
            className="flex min-w-0 flex-col items-center gap-2 rounded-xl px-0.5 py-2 hover:bg-[var(--app-subtle-bg)] active:opacity-65">
            <span className="relative grid size-11 place-items-center rounded-[14px] bg-current/10">
                <item.icon size={23} strokeWidth={1.8} aria-hidden />{badge(item)}
            </span>
            <span className="text-center text-[13px] font-medium leading-tight text-[var(--app-fg)] [overflow-wrap:anywhere]">{t(item.label)}</span>
        </button>
    )
    const row = 'flex min-h-14 w-full items-center gap-3 border-b border-[var(--app-divider)] text-left text-[15px] hover:bg-[var(--app-subtle-bg)]'
    const nav = 'flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm hover:bg-[var(--app-subtle-bg)] aria-pressed:bg-[var(--app-subtle-bg)] aria-pressed:font-semibold'
    function selectGroup(title?: string) {
        setQuery('')
        setCategory(title)
    }
    return <>
        <SessionDetailHeader title={<h1 className="text-lg">{t('features.title')}</h1>} onBack={goBack}
            className="[&>div]:max-w-[1000px]"
            actions={<>
                {!favorites.some(entry => entry.id === 'new') && <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)]"
                    aria-label={t('sessions.new')} onClick={() => void navigate({ to: '/sessions/new' })}>
                    <SquarePen size={20} aria-hidden />
                </button>}
                <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)]"
                    aria-label={t('settings.title')} onClick={() => open(settingsEntry)}><Settings size={20} aria-hidden /></button>
            </>} />
        <main className="app-scroll-y min-h-0 flex-1 bg-[var(--app-bg)] text-[var(--app-fg)]">
            <div className="mx-auto grid max-w-[1000px] items-start gap-6 px-4 pt-3 pb-[max(2rem,var(--app-safe-area-bottom))] md:grid-cols-[12rem_minmax(0,1fr)] md:pt-6">
                <nav aria-label={t('features.categories')} className="sticky top-6 hidden space-y-1 md:block">
                    <button type="button" className={nav} onClick={() => selectGroup()} aria-pressed={!filter && !category}>
                        <LayoutGrid size={18} aria-hidden />{t('features.all')}
                    </button>
                    {featureGroups.map(group => <button key={group.title} type="button" className={nav}
                        aria-pressed={!filter && category === group.title} onClick={() => selectGroup(group.title)}>
                        <group.icon size={18} className={group.color} aria-hidden />{t(group.title)}
                    </button>)}
                </nav>
                <div className="min-w-0">
                    <label className="flex h-11 items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] px-3 focus-within:ring-2 focus-within:ring-[var(--app-link)]">
                        <Search className="shrink-0 text-[var(--app-hint)]" size={18} aria-hidden />
                        <input type="search" value={query} onChange={event => setQuery(event.target.value)}
                            className="w-full bg-transparent text-base outline-none placeholder:text-[var(--app-hint)]"
                            placeholder={t('features.search')} aria-label={t('features.search')} />
                    </label>
                    {filter ? <div className="pt-2">
                        {!results.length && !showEditor && !showSettings && <p role="status" className="py-12 text-center text-sm text-[var(--app-hint)]">{t('features.empty')}</p>}
                        {results.map(({ item, group }) => <button key={item.id} type="button" onClick={() => open(item)} className={row}>
                            <span className="relative text-[var(--app-link)]"><item.icon size={20} aria-hidden />{item.id === 'daily' && badge(item)}</span>
                            {t(item.label)}{item.id === 'monitors' && <MonitorBadge count={down} />}
                            <span className="ml-auto text-xs text-[var(--app-hint)]">{t(group)}</span>
                            <ChevronRight className="text-[var(--app-hint)]" size={16} aria-hidden />
                        </button>)}
                        {showSettings && <button type="button" className={row} onClick={() => void navigate({
                            to: '/settings', state: { featureOrigin: '/features', settingsSearch: query.trim() }
                        })}><Settings size={20} aria-hidden />{t('settings.title')} · {query.trim()}<ChevronRight className="ml-auto" size={16} aria-hidden /></button>}
                        {showEditor && <SessionShortcutSettings>{edit => <button type="button" className={row} onClick={edit} aria-haspopup="dialog">
                            <SlidersHorizontal size={20} aria-hidden />{t('features.shortcuts')}<ChevronRight className="ml-auto" size={16} aria-hidden />
                        </button>}</SessionShortcutSettings>}
                    </div> : <>
                        {!category ? <SessionShortcutSettings>{(edit, canAdd) => (
                            <section aria-label={t('features.favorites')} className="mt-4 rounded-2xl border border-[var(--app-border)] px-3 pb-2">
                                <div className="flex items-center justify-between">
                                    <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                                        <Star size={16} className="fill-amber-400 text-amber-400" aria-hidden />{t('features.favorites')}
                                    </h2>
                                    <button type="button" className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-[var(--app-link)]"
                                        onClick={edit} aria-haspopup="dialog" aria-label={t('features.edit') + ' · ' + t('features.shortcuts')}>
                                        <SlidersHorizontal size={15} aria-hidden />{t('features.edit')}
                                    </button>
                                </div>
                                <div className="grid grid-cols-4 gap-y-1 text-[var(--app-link)] sm:grid-cols-6">
                                    {favorites.map(tile)}
                                    {canAdd && <button type="button" aria-haspopup="dialog" onClick={edit}
                                        className={`flex flex-col items-center gap-2 rounded-xl py-2 text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] ${favorites.length === 4 ? 'max-sm:hidden' : ''}`}>
                                        <span className="grid size-11 place-items-center rounded-[14px] border border-dashed border-[var(--app-border)]">
                                            <Plus size={20} aria-hidden />
                                        </span>
                                        <span className="text-[13px] font-medium leading-tight">{t('features.add')}</span>
                                    </button>}
                                </div>
                            </section>
                        )}</SessionShortcutSettings> : <button type="button" className="mt-4 inline-flex min-h-11 items-center gap-2 text-sm text-[var(--app-link)] md:hidden" onClick={() => selectGroup()}>
                            <X size={15} aria-hidden />{t('features.all')}
                        </button>}
                        {featureGroups.map(group => {
                            if (category && category !== group.title) return null
                            const collapsible = !category && (group.title === 'features.tools' || group.title === 'features.system')
                            const shown = expanded.includes(group.title)
                            return <section key={group.title} className="mt-4 border-b border-[var(--app-divider)] pb-3 last:border-0">
                                <h2 className={`text-[15px] font-semibold ${collapsible ? 'hidden md:block' : ''}`}>{t(group.title)}</h2>
                                {collapsible && <button type="button" aria-expanded={shown}
                                    onClick={() => setExpanded(shown ? expanded.filter(x => x !== group.title) : [...expanded, group.title])}
                                    className="flex min-h-11 w-full items-center gap-2 text-[15px] font-semibold md:hidden">
                                    <group.icon size={18} className={group.color} aria-hidden />{t(group.title)}
                                    <ChevronDown size={16} aria-hidden className={`ml-auto ${shown ? 'rotate-180' : ''}`} />
                                </button>}
                                <div className={`mt-1 grid-cols-4 gap-y-1 sm:grid-cols-6 ${group.color} ${collapsible && !shown ? 'hidden md:grid' : 'grid'}`}>
                                    {group.items.map(tile)}
                                </div>
                            </section>
                        })}
                    </>}
                </div>
            </div>
        </main>
        {pipelines && <ProjectPipelines close={() => setPipelines(false)} />}
    </>
}
