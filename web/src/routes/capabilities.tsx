import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BarChart3, ChevronRight, Database, Globe, Network, Plug, Search, ShieldCheck, SquareTerminal, Workflow } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useTranslation } from '@/lib/use-translation'
import { PluginPage, PluginGroup, PluginRow, pluginPanel } from '@/components/PluginLayout'

type Entry = { id: string; title: string; description: string; icon: typeof Plug; to: string; aliases: string }

export default function CapabilitiesPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const goBack = useAppGoBack('/plugins')
    const { machines, isLoading } = useMachines(api, true)
    const catalog = useQuery({
        queryKey: ['capability-catalog'],
        queryFn: ({ signal }) => api.getCapabilityCatalog(signal),
        staleTime: 30_000
    })
    const [query, setQuery] = useState('')
    const online = machines.filter(machine => machine.active).length
    const entries: Entry[] = useMemo(() => [
        { id: 'cli', title: t('capabilities.cli'), description: t('capabilities.cliDesc'), icon: SquareTerminal, to: '/plugins/cli', aliases: 'shapi cli command agent' },
        { id: 'mcp', title: t('capabilities.mcp'), description: t('capabilities.mcpDesc'), icon: Plug, to: '/plugins/mcp', aliases: 'mcp tools model context protocol' },
        { id: 'api', title: t('capabilities.api'), description: t('capabilities.apiDesc'), icon: Globe, to: '/plugins/api', aliases: 'api services http' },
        { id: 'database', title: t('capabilities.database'), description: t('capabilities.databaseDesc'), icon: Database, to: '/plugins/database', aliases: 'db sql query' },
        { id: 'pipelines', title: t('capabilities.pipelines'), description: t('capabilities.pipelinesDesc'), icon: Workflow, to: '/plugins/pipelines', aliases: 'ci cd pipeline deploy' },
        { id: 'runner', title: t('capabilities.runner'), description: t('capabilities.runnerDesc'), icon: Network, to: '/features', aliases: 'runner machine device' },
        { id: 'security', title: t('capabilities.security'), description: t('capabilities.securityDesc'), icon: ShieldCheck, to: '/plugins/mfa', aliases: 'approval credentials mfa' },
        { id: 'usage', title: t('capabilities.usage'), description: t('capabilities.usageDesc'), icon: BarChart3, to: '/capabilities/usage', aliases: 'usage stats metrics cost optimization' }
    ], [t])
    const term = query.trim().toLowerCase()
    const visible = entries.filter(entry => !term || `${entry.title} ${entry.description} ${entry.aliases}`.toLowerCase().includes(term))
    return <PluginPage title={t('capabilities.title')} onBack={goBack}>
        <section className={pluginPanel + ' overflow-hidden p-4'}>
            <div className="flex items-center justify-between gap-3">
                <div><h2 className="text-[15px] font-semibold">{t('capabilities.status')}</h2><p className="mt-1 text-sm text-[var(--app-hint)]">{isLoading ? t('capabilities.loading') : t('capabilities.runners', { n: online })} · {t('capabilities.registered', { n: catalog.data?.capabilities.length ?? 0 })}</p></div>
                <span aria-hidden className={`size-2 rounded-full ${online ? 'bg-emerald-500' : 'bg-[var(--app-hint)]'}`} />
            </div>
        </section>
        <label className="flex min-h-11 items-center gap-2 rounded-xl bg-[var(--app-bg)] px-3 text-[var(--app-hint)] focus-within:ring-2 focus-within:ring-[var(--app-link)]">
            <Search size={17} aria-hidden /><input type="search" value={query} onChange={event => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-base text-[var(--app-fg)] outline-none" placeholder={t('capabilities.search')} aria-label={t('capabilities.search')} />
        </label>
        <PluginGroup title={t('capabilities.group')}>
            {visible.map(entry => <PluginRow key={entry.id} icon={entry.icon} title={entry.title} status={entry.description}
                onOpen={() => void navigate({ to: entry.to as never })} color="text-[var(--app-link)]" />)}
        </PluginGroup>
        {!visible.length && <p role="status" className="py-12 text-center text-sm text-[var(--app-hint)]">{t('capabilities.empty')}</p>}
        <p className="px-3 text-xs leading-5 text-[var(--app-hint)]">{t('capabilities.hint')}</p>
    </PluginPage>
}
