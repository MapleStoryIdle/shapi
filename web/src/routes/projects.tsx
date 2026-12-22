import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { ChevronDown, Inbox, Kanban, Layers, MessageSquareText, Milestone, Plus, RefreshCw, Settings2, Unplug, Users } from 'lucide-react'
import { projectPmId, type Project, type ProjectCommand } from '@hapi/protocol/schemas'
import { Progress } from '@/components/projects/Progress'
import { SessionToolPage } from '@/components/SessionToolPage'
import { Button } from '@/components/ui/button'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Backlog, Ticket } from '@/components/projects/Board'
import { CreateProject, NewTicket, ProjectPicker, ProjectSettings, Team } from '@/components/projects/Forms'
import { Integrations } from '@/components/projects/Integrations'
import { useCopy } from '@/components/projects/copy'
import { useProjectBoard, useProjects } from '@/hooks/queries/useProjects'
import { useTranslation } from '@/lib/use-translation'
import '@/components/projects/projects.css'

const QuickPm = lazy(() => import('@/components/projects/QuickPm'))

const split = '(min-width: 58rem)'
function subscribe(listener: () => void) {
    const media = window.matchMedia(split)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
}

type Modal = 'pick' | 'create' | 'input' | 'settings'
const tabs = { progress: Milestone, board: Kanban, team: Users, integrations: Unplug }

function Workspace({ scope, project, projects, create }: {
    scope: string; project: Project; projects: Project[]; create: ReturnType<typeof useProjects>['create']
}) {
    const { cn, label } = useCopy()
    const { t } = useTranslation()
    const wide = useSyncExternalStore(subscribe, () => window.matchMedia(split).matches, () => false)
    const { ticket, tab = ticket ? 'board' : 'progress' } = useSearch({ from: '/projects' })
    const navigate = useNavigate()
    const router = useRouter()
    const { board, command } = useProjectBoard(scope, project.id, ticket, tab === 'progress')
    const [modal, setModal] = useState<Modal>()
    const [chat, setChat] = useState(false)
    const data = board.data
    const p = data?.project ?? project
    const pm = projectPmId(p)
    const selected = data?.selected
    const busy = command.isPending || create.isPending
    const detail = !wide && tab === 'board' && !!ticket
    const root = useRef<HTMLDivElement>(null)
    const lastCard = useRef<HTMLElement | null>(null)
    const heading = useRef<HTMLDivElement>(null)
    const titles = {
        pick: cn ? '切换项目' : 'Switch projects', create: cn ? '新建项目' : 'New project',
        input: cn ? '录入需求或缺陷' : 'New item', settings: cn ? '项目设置' : 'Project settings'
    }

    useEffect(() => {
        if (detail) {
            heading.current?.focus({ preventScroll: true })
            root.current?.scrollIntoView({ block: 'start' })
        } else if (lastCard.current) {
            lastCard.current.focus()
            lastCard.current = null
        }
    }, [detail])

    function show(next?: Modal) {
        if (busy) return
        create.reset()
        command.reset()
        setModal(next)
    }

    function switchProject(id: string) {
        setModal(undefined)
        void navigate({ to: '/projects', search: { project: id }, replace: true })
    }
    function openTicket(id: string, card?: HTMLElement) {
        if (!wide) lastCard.current = card ?? root.current
        command.reset()
        void navigate({ to: '/projects', search: { project: p.id, ticket: id }, replace: tab === 'board' && (wide || !!ticket) })
    }
    function back() {
        if (lastCard.current && router.history.canGoBack()) router.history.back()
        else void navigate({ to: '/projects', search: { project: p.id, tab: 'board' }, replace: true })
    }
    function send(input: ProjectCommand) {
        command.mutate(input, { onSuccess: res => {
            if (input.op === 'update') setModal(undefined)
            if ((input.op === 'input' || input.op === 'pm') && res.ticket) {
                setModal(undefined)
                openTicket(res.ticket)
            }
        } })
    }
    const commandError = command.error?.message
    const active = data?.tickets.find(item => !['inbox', 'completed', 'cancelled'].includes(item.state))
    return <SessionToolPage title={detail ? p.name : t('projects.title')} wide onBack={detail ? back : undefined}>
        <div ref={root} className="pm-ui min-w-0 scroll-mt-3" data-split={wide}>
            {!detail && <>
                <div className="pm-top">
                    <button className="pm-switch" aria-label={titles.pick + ' · ' + p.name} aria-haspopup="dialog" disabled={busy} onClick={() => show('pick')}>
                        <span className="pm-mark pm-brand"><Layers aria-hidden size={23} /></span>
                        <span className="min-w-0">
                            <span className="flex items-center gap-2"><span className="truncate text-lg font-semibold sm:text-[22px]">{p.name}</span>
                                <ChevronDown className="pm-muted shrink-0" size={17} aria-hidden /></span>
                            <span className="pm-muted block truncate text-[13px]" title={p.path}>{p.path}</span>
                        </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-2">
                        {pm && tab !== 'progress' && <Button variant="outline" className="pm-open gap-2"
                            aria-label={cn ? '对话 PM' : 'Chat with PM'} onClick={() => setChat(true)} aria-haspopup="dialog">
                            <MessageSquareText size={17} aria-hidden /><span className="hidden sm:inline">{cn ? '对话 PM' : 'Chat with PM'}</span>
                        </Button>}
                        <Button disabled={busy || !data} className="gap-1.5 max-sm:px-3" onClick={() => show('input')} aria-haspopup="dialog">
                            <Plus aria-hidden size={17} /><span>{cn ? '录入' : 'New'}<span className="hidden sm:inline">{cn ? '事项' : ' item'}</span></span>
                        </Button>
                    </div>
                </div>
                <nav className="pm-nav" aria-label={t('projects.title')}>
                    {(Object.keys(tabs) as (keyof typeof tabs)[]).map(key => {
                        const Icon = tabs[key]
                        return <button key={key} disabled={busy} aria-current={key === tab ? 'page' : undefined}
                            onClick={() => {
                                command.reset()
                                void navigate({ to: '/projects', search: { project: p.id,
                                    tab: key, ticket: wide ? ticket : undefined }, replace: true })
                            }}>
                            <Icon className="max-sm:hidden" aria-hidden size={17} />{label(key)}
                            {key === 'team' && <span className="pm-count max-sm:hidden">{Object.keys(p.members).length + (pm && !p.members.pm ? 1 : 0)}</span>}
                        </button>
                    })}
                    <span className="ml-auto" />
                    <button className="pm-icon pm-refresh" title={cn ? '刷新' : 'Refresh'} aria-label={cn ? '刷新' : 'Refresh'}
                        disabled={board.isFetching || busy} onClick={() => void board.refetch()}>
                        <RefreshCw size={17} aria-hidden className={board.isFetching ? 'motion-safe:animate-spin' : ''} />
                    </button>
                    <button title={titles.settings} className="pm-icon" aria-label={titles.settings} aria-haspopup="dialog"
                        disabled={busy || !data} onClick={() => show('settings')}><Settings2 size={18} aria-hidden /></button>
                </nav>
            </>}
            {board.error && <div className="pm-card flex flex-wrap items-center justify-between gap-3 p-4">
                <p role="alert" className="pm-danger text-sm">{board.error.message}</p>
                <Button variant="outline" onClick={ticket ? back : () => void board.refetch()}>{ticket ? label('board') : cn ? '重试' : 'Retry'}</Button>
            </div>}
            {!modal && commandError && tab !== 'board' && <p role="alert" className="pm-danger mb-3 text-sm">{commandError}</p>}
            {!data ? !board.error && <Pending /> : tab === 'progress' ?
                <Progress data={data} open={openTicket} chat={pm ? () => setChat(true) : undefined}
                    stale={!!board.error || board.isPaused} select={id => void navigate({ to: '/projects',
                    search: { project: p.id, tab: 'progress', ticket: id }, replace: true })} /> :
                tab === 'team' ? <Team project={p} /> : tab === 'integrations'
                ? <Integrations data={data} busy={busy} token={command.data?.token} send={send} /> :
                !data.tickets.length && !selected ? <div className="pm-card grid justify-items-center gap-4 px-4 py-14">
                    <Inbox size={36} className="pm-blue" aria-hidden />
                    <h2 className="font-semibold">{cn ? '还没有需求或缺陷' : 'No items yet'}</h2>
                    <Button variant="outline" onClick={() => show('input')}>{titles.input}</Button>
                </div> : <div className="pm-board">
                    <div hidden={detail}>
                        <Backlog items={data.tickets} pick={openTicket} busy={busy} selected={wide ? ticket ?? selected?.id : undefined} />
                    </div>
                    {(wide || detail) && <div className="min-w-0 outline-none" tabIndex={-1} ref={heading} key={ticket}>
                        {selected && (!ticket || ticket === selected.id) ?
                            <Ticket key={selected.id + ':' + selected.state} ticket={selected} send={send} command={command.variables}
                                project={p} recovery={data.recovery} settings={() => show('settings')}
                                integrations={() => void navigate({ to: '/projects', search: { project: p.id, tab: 'integrations' } })}
                                refresh={() => void board.refetch()} refreshing={board.isFetching}
                                busy={busy || board.isPlaceholderData}
                                error={!modal ? commandError : undefined} locked={!!active && active.id !== selected.id} /> : <Pending />}
                    </div>}
                </div>}
        </div>
        {chat && pm && <Suspense fallback={<Pending />}>
            <QuickPm key={pm} session={pm} id={p.id} scope={scope} close={() => setChat(false)} />
        </Suspense>}
        <BottomDrawer open={!!modal} title={modal ? titles[modal] : ''} onOpenChange={open => { if (!open) show() }}
            busy={busy} desktopDialog inputDialog={modal !== 'pick'}>
            {modal === 'pick' && <ProjectPicker projects={projects} current={p.id} select={switchProject} add={() => show('create')} />}
            {modal === 'create' && <CreateProject create={create} onCreated={switchProject} />}
            {modal === 'settings' && <ProjectSettings project={p} send={send} busy={busy} />}
            {modal === 'input' && <NewTicket busy={busy} send={send} project={p} occupied={!!active} />}
            {commandError && <p role="alert" className="pm-danger mt-2 text-sm">{commandError}</p>}
        </BottomDrawer>
    </SessionToolPage>
}

function Pending() {
    const { cn } = useCopy()
    return <div className="pm-card grid gap-4 p-6 motion-safe:animate-pulse" role="status" aria-label={cn ? '加载中' : 'Loading'}>
        <div className="h-6 w-2/5 rounded bg-[var(--app-secondary-bg)]" />
        <div className="h-24 rounded-lg bg-[var(--app-secondary-bg)]" />
    </div>
}

export default function ProjectsPage() {
    const { t } = useTranslation()
    const { cn } = useCopy()
    const { scope, list, create } = useProjects()
    const { project: id } = useSearch({ from: '/projects' })
    const navigate = useNavigate()
    const current = list.data?.find(p => p.id === id) ?? list.data?.[0]
    if (current && list.data) return <Workspace project={current} key={scope + current.id} scope={scope} projects={list.data} create={create} />
    return <SessionToolPage title={t('projects.title')}>
        <div className="pm-ui mx-auto w-full max-w-lg">
            {list.error ? <div role="alert" className="grid gap-3"><p>{list.error.message}</p>
                <Button onClick={() => void list.refetch()}>{cn ? '重试' : 'Retry'}</Button></div> :
                !list.data ? <Pending /> : <div className="pm-card grid gap-5 p-6">
                    <span className="pm-mark pm-brand"><Layers aria-hidden size={22} /></span>
                    <h1 className="text-xl font-semibold">{cn ? '新建项目' : 'Create project'}</h1>
                    <CreateProject create={create} onCreated={id => void navigate({ to: '/projects', search: { project: id }, replace: true })} />
                </div>}
        </div>
    </SessionToolPage>
}
