import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Bell, Mail, Bug, BrainCircuit, Database, Globe, CodeXml, MessagesSquare, Plug, Mic2, Search, ShieldCheck, SquareTerminal, Table2, Workflow, Network } from 'lucide-react'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { PluginGroup, PluginPage, PluginRow, pluginPanel, type PluginRowProps } from '@/components/PluginLayout'
import { useMachines } from '@/hooks/queries/useMachines'
import { useZenTaoStatus } from '@/hooks/queries/useZenTao'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useLocalPluginEnabled } from '@/hooks/useLocalPluginEnabled'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

export default function PluginsPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const goBack = useAppGoBack()
    const [showViewer, setShowViewer] = useState(false)
    const { machines, isLoading } = useMachines(api, true)
    const machine = machines.find(item => item.active)
    const voice = useLocalPluginEnabled('voice')
    const viewer = useLocalPluginEnabled('code-viewer')
    const terminal = useLocalPluginEnabled('terminal')
    const zen = useZenTaoStatus(api)
    const memory = useQuery({ queryKey: ['openviking-plugin'], queryFn: () => api.getOpenVikingPluginSettings(), retry: false })
    const bark = useQuery({ queryKey: ['bark-settings'], queryFn: () => api.getBarkSettings(), retry: false })
    const failed = t('plugins.settingsFailed')

    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState<'all' | 'enabled' | 'attention'>('all')
    const groups: { title: string; color: string; rows: (Omit<PluginRowProps, 'toggle'> & { aliases?: string })[] }[] = [
        {
            title: t('plugins.access'), color: 'text-cyan-700 dark:text-cyan-300',
            rows: [
                { icon: Network, title: t('capabilities.title'), aliases: 'registry tools entry', onOpen: () => void navigate({ to: '/capabilities' }) },
                { icon: SquareTerminal, title: t('plugins.cli'), onOpen: () => void navigate({ to: '/plugins/cli' }) },
                { icon: Globe, title: t('features.api'), onOpen: () => void navigate({ to: '/plugins/api' }) },
                { icon: Plug, title: t('plugins.mcp'), onOpen: () => void navigate({ to: '/plugins/mcp' }) },
                { icon: Database, title: t('plugins.database'), aliases: 'SQL database', onOpen: () => void navigate({ to: '/plugins/database' }) }
            ]
        },
        {
            title: t('plugins.tools'), color: 'text-[var(--app-link)]',
            rows: [
                {
                    icon: Bug, title: t('plugins.zentao'), aliases: 'zentao bug', onOpen: () => void navigate({ to: '/plugins/zentao' }),
                    enabled: zen.data?.configured ? zen.data.enabled : undefined,
                    status: zen.isError ? failed : zen.data && !zen.data.configured ? t('plugins.needsSetup') : undefined
                },
                { icon: Workflow, title: t('plugins.pipelineConfig'), aliases: 'CI CD pipeline', onOpen: () => void navigate({ to: '/plugins/pipelines' }) },
                { icon: Table2, title: t('dataView.title'), aliases: 'CSV JSON', onOpen: () => void navigate({ to: '/plugins/data' }) },
                { icon: ShieldCheck, title: t('mfa.title'), aliases: 'TOTP', onOpen: () => void navigate({ to: '/plugins/mfa' }) }
            ]
        },
        {
            title: t('plugins.session'), color: 'text-violet-600 dark:text-violet-300',
            rows: [
                {
                    icon: SquareTerminal, title: t('plugins.terminal.title'), aliases: 'terminal shell',
                    onOpen: () => void navigate({ to: '/plugins/terminal' }),
                    enabled: terminal.enabled
                },
                {
                    icon: CodeXml, title: t('plugins.viewer'), aliases: 'code viewer',
                    enabled: viewer.enabled, onOpen: () => setShowViewer(true)
                },
                {
                    icon: Mic2, title: t('plugins.voice.title'), aliases: 'voice',
                    onOpen: () => void navigate({ to: '/plugins/voice' }),
                    enabled: voice.enabled
                },
                {
                    icon: BrainCircuit, title: 'OpenViking', aliases: '记忆 memory',
                    enabled: memory.data?.enabled,
                    status: memory.isError ? failed : memory.data?.enabled && !isLoading && !machine ? t('plugins.offline') : undefined,
                    onOpen: () => void navigate({ to: '/plugins/openviking', search: { machineId: machine?.id } })
                }
            ]
        },
        {
            title: t('plugins.messages'), color: 'text-teal-700 dark:text-teal-300',
            rows: [
                { icon: Mail, title: t('plugins.mail'), aliases: 'IMAP QQ 网易 email inbox 收件箱', onOpen: () => void navigate({ to: '/plugins/mail' }) },
                {
                    icon: Bell, title: t('plugins.notifications.title'), aliases: 'Bark 推送',
                    enabled: bark.data?.configured ? bark.data.enabled !== false : undefined,
                    status: bark.isError ? failed : bark.data && !bark.data.configured ? t('plugins.setupBark') : undefined,
                    onOpen: () => void navigate({ to: '/plugins/notifications' })
                },
                { icon: MessagesSquare, title: t('plugins.dws'), aliases: 'DingTalk', onOpen: () => void navigate({ to: '/plugins/dws' }) }
            ]
        }
    ]
    const term = search.trim().toLowerCase()
    const matches = groups.map(group => ({
        ...group,
        rows: group.rows.filter(row => [group.title, row.title, row.aliases, row.status].join(' ').toLowerCase().includes(term))
    }))
    const rows = matches.flatMap(group => group.rows)
    const filters = {
        all: () => true,
        enabled: (row: PluginRowProps) => row.enabled === true,
        attention: (row: PluginRowProps) => !!row.status
    }
    const visible = matches.map(group => ({ ...group, rows: group.rows.filter(filters[filter]) })).filter(group => group.rows.length)

    return <PluginPage title={t('features.plugins')} onBack={goBack}>
        <label className="flex min-h-11 items-center gap-2 rounded-xl bg-[var(--app-bg)] px-3 text-[var(--app-hint)] focus-within:ring-2 focus-within:ring-[var(--app-link)]">
            <Search size={17} aria-hidden />
            <input type="search" aria-label={t('plugins.search')} placeholder={t('plugins.search')}
                className="min-w-0 flex-1 bg-transparent text-base text-[var(--app-fg)] outline-none"
                value={search} onChange={event => { setSearch(event.target.value); setFilter('all') }} />
        </label>
        <div className="flex flex-wrap gap-2">
            {(['all', 'enabled', 'attention'] as const).map(key => {
                const count = rows.filter(filters[key]).length
                return <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[var(--app-bg)] px-3 text-[13px] font-medium aria-pressed:bg-[var(--app-button)] aria-pressed:text-[var(--app-button-text)]">
                    {key !== 'all' && count > 0 && <span aria-hidden className={'size-1.5 rounded-full ' + (key === 'enabled' ? 'bg-emerald-500' : 'bg-amber-500')} />}
                    {t('plugins.filter.' + key)} <span className="tabular-nums opacity-80">{count}</span>
                </button>
            })}
        </div>
        {!visible.length && <p role="status" className="py-12 text-center text-sm text-[var(--app-hint)]">
            {t(!term && filter === 'attention' ? 'plugins.noIssues' : 'plugins.empty')}
        </p>}
        <div className="grid items-start gap-4 sm:grid-cols-2">
            {visible.map(group => <PluginGroup key={group.title} title={group.title}>
                {group.rows.map(row => <PluginRow key={row.title} {...row} color={group.color} />)}
            </PluginGroup>)}
        </div>
        <BottomDrawer open={showViewer} onOpenChange={setShowViewer} title={t('plugins.viewer')} desktopDialog desktopClassName="max-w-md">
            <div className="p-4">
                <section className={pluginPanel}>
                    <PluginRow icon={CodeXml} title={t('plugins.viewer.toggle')}
                        toggle={{ label: t('plugins.viewer.toggle'), checked: viewer.enabled, onChange: viewer.setEnabled }} />
                </section>
            </div>
        </BottomDrawer>
    </PluginPage>
}
