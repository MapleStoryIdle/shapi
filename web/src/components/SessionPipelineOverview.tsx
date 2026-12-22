import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useState, type ReactNode } from 'react'
import { PipelineBranchPicker } from './PipelineBranchPicker'
import { ArrowLeft, ChevronDown, ChevronRight, FolderGit2, GitBranch, History, RefreshCw } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { parseGithubRunLink, type PipelineChoice, type PipelineCardProvider, type PipelineRun } from '@hapi/protocol/schemas'
import { ApiError, type ApiClient } from '@/api/client'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { PipelineDetails, PipelineLabel, PipelineSummary, PipelineTiming } from '@/components/PipelineRunView'
import { pipelineQueryKey, usePipelinePageVisible } from '@/hooks/queries/useSessionPipelines'
import { useTranslation } from '@/lib/use-translation'
import { pipelineHistory, pipelineOrder, pipelineProject, rememberPipeline, repoKey, usePipelineHistoryKey } from '@/lib/pipeline-history'
import { previewableWebUrl, useChatPreview } from '@/components/ChatPreviewContext'

const selectClass = 'min-h-11 min-w-0 max-w-full flex-1 truncate bg-transparent text-sm font-medium'
const runKey = (run: PipelineRun) => [run.provider, run.pipelineId, run.id].join(':')

export function SessionPipelineOverview({ api, sessionId, close, project, sessionPicker, onShown }: {
    api: ApiClient
    sessionId: string
    close: () => void
    project?: { machineId?: string; path?: string } | null
    sessionPicker?: ReactNode
    onShown?: () => void
}) {
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const preview = useChatPreview()
    const visible = usePipelinePageVisible()
    const key = usePipelineHistoryKey()
    const projectId = pipelineProject(project)
    const [history, setHistory] = useState(() => pipelineHistory(key))
    const recent = history.filter(item => item.project === projectId)
    const [choice, setChoice] = useState<PipelineChoice>()
    const [picking, setPicking] = useState(false)
    const [runId, setRunId] = useState('')
    const [confirmation, setConfirmation] = useState<Awaited<ReturnType<ApiClient['preparePipelineTrigger']>> | null>(null)
    const [githubInput, setGithubInput] = useState('')
    const [notice, setNotice] = useState<string | null>(null)
    const targets = useQuery({
        queryKey: ['session-pipeline-targets', sessionId],
        queryFn: ({ signal }) => api.getPipelineTargets(sessionId, signal), retry: false
    })
    const rank = pipelineOrder(recent, 'repo')
    const candidates = [...(targets.data?.targets ?? [])].sort((a, b) => rank(repoKey(b)) - rank(repoKey(a)))
    const saved = choice ?? recent.find(item => candidates.some(candidate => repoKey(candidate) === item.repo))
    const matched = candidates.find(item => repoKey(item) === saved?.repo)
    const target = matched ?? (candidates.length === 1 ? candidates[0] : undefined)
    const selected = matched ? saved : undefined
    const repository = target && repoKey(target)
    const recentBranches = recent.filter(item => item.repo === repository).slice(0, 5).map(item => item.branch)
    const branch = selected?.branch ?? target?.branch
    const chosenProvider = selected?.provider
    const pipelineId = selected?.pipelineId ?? ''
    function choose(next?: PipelineChoice) {
        setChoice(next)
        setGithubInput('')
        setNotice(null)
        setPicking(false)
        setRunId('')
    }
    const sha = useQuery({
        queryKey: ['session-pipeline-ref', sessionId, target?.id, branch],
        queryFn: ({ signal }) => api.getPipelineTargetRef(sessionId, target!.id, signal, branch), enabled: !!target && visible, retry: false,
        staleTime: 15_000, refetchOnWindowFocus: false
    })
    const overview = useQuery({
        queryKey: ['session-pipeline-overview', sessionId, target?.id, branch, chosenProvider, pipelineId],
        queryFn: ({ signal }) => api.getPipelineOverview(sessionId, {
            target: target!.id, branch, provider: chosenProvider, pipelineId: pipelineId || undefined
        }, signal),
        enabled: !!target && visible,
        retry: false,
        refetchOnWindowFocus: false,
        refetchInterval: query => {
            if (!visible || query.state.error) return false
            const statuses = query.state.data?.runs.map(run => run.status) ?? []
            if (statuses.some(status => status === 'running' || status === 'queued')) return 10_000
            return statuses.includes('waiting') ? 30_000 : false
        },
        refetchIntervalInBackground: false
    })
    const providers = overview.data?.providers ?? []
    const verified = Boolean(sha.data?.sha && !sha.isError && overview.isSuccess)
    useEffect(() => {
        if (!projectId || !repository || !branch || !verified) return
        setHistory(rememberPipeline(key, {
            project: projectId, session: sessionId, repo: repository, branch, provider: chosenProvider,
            pipelineId: pipelineId || undefined
        }))
    }, [key, projectId, sessionId, repository, branch, chosenProvider, pipelineId, verified])
    const provider = chosenProvider ? providers.find(item => item.provider === chosenProvider) : providers[0]
    const definition = provider?.pipelines.find(pipeline => pipeline.id === pipelineId)
        ?? (!pipelineId && provider?.pipelines.length === 1 ? provider.pipelines[0] : undefined)
    const canTrigger = Boolean(target && provider?.triggerEnabled && sha.data?.sha && !sha.isError && !overview.isError &&
        (provider.provider === 'gitlab' || definition?.canTrigger))
    const runs = overview.data?.runs ?? []
    const latest = runs[0]
    const remaining = runs.slice(1)
    const detail = runs.find(run => runKey(run) === runId)
    function refresh() {
        void targets.refetch()
        if (target) {
            void sha.refetch()
            void overview.refetch()
        }
    }
    function showError(error: unknown) {
        const code = error instanceof ApiError ? error.code : null
        setNotice(t(code === 'pipeline_trigger_unknown' ? 'pipelines.triggerUnknown'
            : code === 'pipeline_target_changed' || code === 'pipeline_ref_unavailable' ? 'pipelines.targetChanged'
                : code === 'pipeline_trigger_rejected' ? 'pipelines.triggerRejected' : 'pipelines.triggerFailed'))
    }
    const scan = useMutation({
        mutationFn: () => api.scanSessionPipelines(sessionId),
        onMutate: () => setNotice(null),
        onSuccess: ({ added, partial }) => {
            if (added) {
                void queryClient.invalidateQueries({ queryKey: pipelineQueryKey(sessionId) })
                setNotice(t('pipelines.scanAdded', { count: added }))
            } else if (partial) setNotice(t('pipelines.incompleteStatus'))
        },
        onError: () => setNotice(t('pipelines.scanFailed'))
    })
    const prepare = useMutation({
        mutationFn: () => {
            if (provider?.provider !== 'gitlab' && provider?.provider !== 'yunxiao') throw new Error('Read only')
            return api.preparePipelineTrigger(sessionId, {
                target: target!.id, branch, provider: provider.provider, pipelineId: definition?.id
            })
        },
        onMutate: () => setNotice(null),
        onSuccess: setConfirmation,
        onError: showError
    })
    function showInChat() {
        void queryClient.invalidateQueries({ queryKey: pipelineQueryKey(sessionId) })
        void queryClient.invalidateQueries({ queryKey: ['session-pipeline-overview', sessionId], refetchType: 'none' })
        close()
        onShown?.()
    }
    const githubLink = parseGithubRunLink(githubInput, target?.project)
    const attach = useMutation({
        mutationFn: (link: NonNullable<typeof githubLink>) => api.attachGithubRun(sessionId, link),
        onMutate: () => setNotice(null),
        onSuccess: showInChat,
        onError: () => setNotice(t('pipelines.githubMissing'))
    })
    const display = useMutation({
        mutationFn: () => api.displaySessionPipeline(sessionId, {
            target: target!.id, branch: branch!, provider: latest.provider, pipelineId: latest.pipelineId, runId: latest.id
        }),
        onMutate: () => setNotice(null),
        onSuccess: showInChat,
        onError: error => {
            setNotice(t(error instanceof ApiError && error.code === 'pipeline_run_changed' ? 'pipelines.changed' : 'pipelines.displayFailed'))
            void overview.refetch()
        }
    })
    const trigger = useMutation({
        mutationFn: (id: string) => api.triggerSessionPipeline(sessionId, id),
        onSuccess: showInChat,
        onError: showError
    })
    const busy = trigger.isPending || display.isPending || prepare.isPending || attach.isPending
    const title = detail?.name ?? t('pipelines.title')
    return <>
        <ChatDetailDialog open onOpenChange={value => { if (!value && !busy) close() }} title={title}
            header={<div className="flex min-w-0 items-center gap-2">
                {detail ? <button type="button" aria-label={t('pipelines.backToRuns')} onClick={() => setRunId('')}
                    className="flex size-11 shrink-0 items-center justify-center"><ArrowLeft className="size-5" /></button> : null}
                <Dialog.Title className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</Dialog.Title>
                {!detail ? <button type="button" onClick={() => scan.mutate()}
                    disabled={busy || scan.isPending} aria-busy={scan.isPending}
                    className="inline-flex min-h-11 shrink-0 items-center gap-1.5 text-sm font-medium text-[var(--app-link)] disabled:opacity-60">
                    {scan.isPending ? <RefreshCw className="size-4 motion-safe:animate-spin" /> : <History className="size-4" />}
                    {t('pipelines.scanRecent')}
                </button> : null}
                {!detail ? <button type="button" aria-label={t('pipelines.refresh')} onClick={refresh}
                    disabled={busy || targets.isFetching || overview.isFetching}
                    className="flex size-11 shrink-0 items-center justify-center text-[var(--app-hint)] disabled:opacity-50">
                    <RefreshCw className="size-4" />
                </button> : null}
            </div>}
            bodyClassName="space-y-3" testId="session-pipeline-overview"
            footer={detail || picking || (!latest && !provider?.triggerEnabled) ? undefined :
                <div className="flex min-h-12 gap-2">
                    {latest ? <button type="button" disabled={busy || overview.isError} onClick={() => display.mutate()}
                        className="min-h-11 flex-1 rounded-xl border border-[var(--app-border)] px-2 text-sm font-medium disabled:opacity-50">
                        {display.isPending ? t('loading') : t('pipelines.display')}
                    </button> : null}
                    {provider?.triggerEnabled ? <button type="button" disabled={!canTrigger || busy}
                        onClick={() => prepare.mutate()}
                        className="min-h-11 flex-1 rounded-xl bg-[var(--app-button)] px-2 text-sm font-medium text-[var(--app-button-text)] disabled:opacity-50">
                        {t('pipelines.trigger')}
                    </button> : null}
                </div>}>
            {detail ? <>
                <div className="text-sm text-[var(--app-hint)]">{branch}</div>
                <PipelineDetails run={detail} live={visible} showStatus />
                {detail.url ? <a href={detail.url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-2 text-sm text-[var(--app-markdown-link)]"
                    onClick={event => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                        const url = previewableWebUrl(event.currentTarget.href)
                        if (url && preview?.({ type: 'url', url })) event.preventDefault()
                    }}>
                    {t('pipelines.openRun')}<ChevronRight className="size-4" />
                </a> : null}
            </> : <>
                <fieldset disabled={busy} className="min-w-0 space-y-2">
                    {sessionPicker}
                    {candidates.length ? <div className="rounded-xl border border-[var(--app-border)] px-3">
                        <div className="flex min-h-11 items-center gap-2">
                            <FolderGit2 className="size-4 shrink-0 text-[var(--app-hint)]" />
                            {candidates.length === 1 ? <span className="min-w-0 flex-1 truncate text-sm font-medium" title={target?.cwd}>{target?.project}</span>
                                : <select className={selectClass} aria-label={t('pipelines.repository')} value={target?.id ?? ''} onChange={event => {
                                    const item = candidates.find(candidate => candidate.id === event.target.value)
                                    if (item) choose(recent.find(entry => entry.repo === repoKey(item))
                                        ?? { repo: repoKey(item), branch: item.branch })
                                }}>
                                    <option value="">{t('pipelines.chooseRepository')}</option>
                                    {candidates.map(item => <option key={item.id} value={item.id}>
                                        {item.project} · {item.remote}
                                        {item.id === targets.data?.suggestedId ? ' · ' + t('pipelines.lastPush') : ''}
                                    </option>)}
                                </select>}
                            {providers.length > 1 || (providers.length && !provider) ? <select aria-label={t('pipelines.provider')} className="min-h-11 max-w-[45%] bg-transparent text-xs"
                                value={provider?.provider ?? ''} onChange={event => {
                                    choose({ repo: repoKey(target!), branch: branch!, provider: event.target.value as PipelineCardProvider })
                                }}>
                                {!provider && <option value="" disabled>{t('pipelines.provider')}</option>}
                                {providers.map(item => <option key={item.provider} value={item.provider}>{t('pipelines.provider.' + item.provider)}</option>)}
                            </select> : provider ? <span className="shrink-0 text-xs text-[var(--app-hint)]">{t('pipelines.provider.' + provider.provider)}</span> : null}
                        </div>
                        {target && branch ? <div className="border-t border-[var(--app-divider)]">
                            {picking ? <PipelineBranchPicker api={api} target={target.id} branch={branch} sessionId={sessionId}
                                recent={recentBranches}
                                cancel={() => setPicking(false)} select={name => choose(
                                    recent.find(item => item.repo === repository && item.branch === name
                                        && item.provider === provider?.provider)
                                    ?? { repo: repoKey(target), branch: name, provider: provider?.provider, pipelineId: pipelineId || undefined }
                                )} />
                                : <button type="button" onClick={() => setPicking(true)} aria-label={t('pipelines.branch') + ': ' + branch}
                                    className="flex min-h-11 w-full items-center gap-2 text-xs">
                                    <GitBranch className="size-4 shrink-0 text-[var(--app-hint)]" />
                                    <span className="min-w-0 flex-1 truncate text-left font-mono">{branch}</span>
                                    {sha.data?.sha ? <span className="font-mono text-[var(--app-hint)]">
                                        {t('pipelines.remoteSha', { sha: sha.data.sha.slice(0, 8) })}</span> : null}
                                    <ChevronDown className="size-4 shrink-0 text-[var(--app-hint)]" />
                                </button>}
                        </div> : null}
                    </div> : null}
                    {provider && (provider.pipelines.length > 1 || (pipelineId && !definition)) ? <select className={selectClass + ' w-full rounded-xl border border-[var(--app-border)] px-3'}
                        aria-label={t('pipelines.title')} value={pipelineId} onChange={event => choose({
                            repo: repoKey(target!), branch: branch!, provider: provider.provider, pipelineId: event.target.value || undefined
                        })}>
                        <option value="">{t('pipelines.recentRuns')}</option>
                        {pipelineId && !definition && <option value={pipelineId} disabled>#{pipelineId}</option>}
                        {provider.pipelines.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select> : null}
                    {provider?.provider === 'github' && !picking && <form className="flex items-center gap-2" onSubmit={event => {
                        event.preventDefault()
                        if (githubLink && !busy) attach.mutate(githubLink)
                    }}>
                        <input className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--app-border)] bg-transparent px-3 text-sm"
                            value={githubInput} onChange={e => { setGithubInput(e.target.value); setNotice(null) }}
                            placeholder={t('pipelines.githubInput')} aria-label={t('pipelines.githubInput')} maxLength={512} />
                        <button disabled={!githubLink || busy} className="min-h-11 shrink-0 px-2 text-sm font-medium text-[var(--app-link)] disabled:opacity-50">
                            {attach.isPending ? t('loading') : t('pipelines.githubAttach')}
                        </button>
                    </form>}
                </fieldset>
                {targets.isPending || (target && overview.isPending) ? <p role="status" className="py-3 text-sm text-[var(--app-hint)]">{t('loading')}</p> : null}
                {targets.isError || overview.isError || overview.data?.partial ? <p role="status" className="py-2 text-sm text-[var(--app-hint)]">{t('pipelines.incompleteStatus')}</p> : null}
                {targets.isSuccess && !candidates.length ? <p className="py-3 text-sm text-[var(--app-hint)]">{t('pipelines.noCheckout')}</p> : null}
                {target && overview.isSuccess && !runs.length && !overview.data.partial
                    ? <p className="py-3 text-sm text-[var(--app-hint)]">{t(provider?.provider === 'yunxiao' ? 'pipelines.noRecentRuns'
                        : provider ? 'pipelines.noRuns' : 'pipelines.noProviderMatch')}</p> : null}
                {notice ? <p role="status" className="text-sm text-[var(--app-hint)]">{notice}</p> : null}
                {latest && !picking ? <button type="button" className="pipeline-card" title={t('pipelines.latest')}
                    onClick={() => setRunId(runKey(latest))}>
                    <PipelineSummary run={latest} live={visible} />
                </button> : null}
                {remaining.length && !picking ? <div className="divide-y divide-[var(--app-divider)]">
                    {remaining.map(run => <button type="button" key={runKey(run)} className="flex min-h-12 w-full items-center gap-2 py-2 text-left"
                        onClick={() => setRunId(runKey(run))}>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{run.name} <span className="text-xs text-[var(--app-hint)]">#{run.id}</span></span>
                            <PipelineTiming run={run} live={visible} /></span>
                        <PipelineLabel status={run.status} /><ChevronRight className="size-4 shrink-0 text-[var(--app-hint)]" />
                    </button>)}
                </div> : null}
            </>}
        </ChatDetailDialog>
        {confirmation ? <ConfirmDialog isOpen onClose={() => { if (!trigger.isPending) setConfirmation(null) }}
            title={t('pipelines.triggerTitle')} confirmLabel={t('pipelines.confirmTrigger')} confirmingLabel={t('pipelines.triggering')}
            isPending={trigger.isPending}
            description={<>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                    <dt>{t('pipelines.provider')}</dt><dd>{t('pipelines.provider.' + confirmation.provider)}</dd>
                    <dt>{t('pipelines.repository')}</dt><dd className="break-all">{confirmation.git.host}/{confirmation.git.project}</dd>
                    <dt>{t('pipelines.branch')}</dt><dd className="break-all">{confirmation.git.branch}</dd>
                    <dt>{t('pipelines.revision')}</dt><dd className="break-all font-mono">{confirmation.git.sha}</dd>
                    {confirmation.pipelineName ? <><dt>{t('pipelines.title')}</dt><dd>{confirmation.pipelineName}</dd></> : null}
                </dl>
                <p className="mt-3 text-sm text-[var(--app-hint)]">{t('pipelines.noPush')}</p>
            </>}
            onConfirm={async () => {
                try { await trigger.mutateAsync(confirmation.id) } catch { /* Known/unknown result is shown in the overview. */ }
                setConfirmation(null)
            }} /> : null}
    </>
}
