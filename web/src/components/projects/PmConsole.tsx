import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, LoaderCircle, RefreshCw } from 'lucide-react'
import { projectPmId, type ProjectCommand } from '@hapi/protocol/schemas'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useProjectBoard } from '@/hooks/queries/useProjects'
import type { PmMode, PmPanel } from '@/hooks/mutations/usePmSend'
import { useAppContext } from '@/lib/app-context'
import { getWorkbenchScope } from '@/lib/workbench'
import { queryKeys } from '@/lib/query-keys'
import { randomId } from '@/lib/randomId'
import { Costs } from './Costs'
import { Automation } from './Automation'
import { Progress, TicketPicker } from './Progress'
import { Ticket } from './Board'
import { NewTicket, ProjectSettings, Team } from './Forms'
import { Integrations } from './Integrations'
import { useCopy } from './copy'
import './projects.css'

type Props = { panel: PmPanel; close: () => void }
const modes: PmMode[] = ['progress', 'costs', 'automation', 'ticket', 'input', 'tests', 'team', 'settings', 'integrations']

function AppendTests({ ticket, remaining, draft, busy, send }: {
    ticket: string; remaining: number; draft?: string; busy: boolean; send: (input: ProjectCommand) => void
}) {
    const { cn } = useCopy()
    const [text, setText] = useState(draft ?? '')
    const [eventId] = useState(randomId)
    return <form className="pm-form" onSubmit={event => {
        event.preventDefault()
        if (!busy && text.trim() && text.length <= remaining) {
            send({ op: 'input', input: { kind: 'testcase', eventId, target: ticket, content: text.trim() } })
        }
    }}>
        <label>{cn ? '追加测试用例' : 'Append tests'}
            <textarea rows={5} className="pm-field" value={text} onChange={e => setText(e.target.value)} />
        </label>
        {text.length > remaining && <span role="alert" className="pm-danger text-sm">
            {cn ? '用例合计不能超过 1600 字' : 'Combined tests cannot exceed 1600 characters'}
        </span>}
        <Button disabled={busy || !text.trim() || text.length > remaining}>{cn ? '保存用例' : 'Save tests'}</Button>
    </form>
}

function Controls({ panel, close, scope, id }: Props & { scope: string; id: string }) {
    const { cn, label } = useCopy()
    const [mode, setMode] = useState(panel.mode)
    const [ticket, setTicket] = useState(panel.ticket)
    const { board, command } = useProjectBoard(scope, id, ticket, mode === 'progress' || mode === 'costs', panel.sessionId)
    const data = board.data
    const selected = data?.selected
    const busy = command.isPending
    const active = data?.tickets.find(t => !['inbox', 'completed', 'cancelled'].includes(t.state))
    const tests = cn ? '追加用例' : 'Append tests'
    function switchMode(next: PmMode, item = ticket) {
        if (busy) return
        command.reset()
        setTicket(item)
        setMode(next)
    }
    function send(input: ProjectCommand) {
        command.mutate(input, { onSuccess: result => {
            if (input.op === 'input' || input.op === 'pm') switchMode('ticket', result.ticket)
            if (input.op === 'update') close()
        } })
    }
    return <BottomDrawer open inputDialog desktopDialog desktopClassName="sm:max-w-4xl" title={'PM · ' + (data?.project.name ?? (cn ? '项目管理' : 'Projects'))}
        busy={busy} onOpenChange={open => { if (!open && !busy) close() }}>
        <div className="pm-ui grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <select className="pm-field flex-1" aria-label={cn ? 'PM 操作' : 'PM action'} disabled={busy} value={mode}
                    onChange={e => switchMode(e.target.value as PmMode)}>
                    {modes.map(key => <option key={key} value={key}>{key === 'tests' ? tests : label(key)}</option>)}
                </select>
                <button className="pm-icon" disabled={busy || board.isFetching} aria-label={cn ? '刷新' : 'Refresh'}
                    onClick={() => void board.refetch()}><RefreshCw size={17} aria-hidden /></button>
                <Link className="pm-blue inline-flex items-center gap-1 text-sm" to="/projects"
                    search={{ project: id, tab: 'progress', ticket: selected?.id }}>
                    {cn ? '进度页' : 'Progress page'}<ArrowUpRight size={16} aria-hidden />
                </Link>
            </div>
            {(board.error || (mode !== 'ticket' && command.error)) && <p className="pm-danger text-sm" role="alert">{(board.error ?? command.error)?.message}</p>}
            {!data || board.isPlaceholderData ? !board.error && <LoaderCircle className="pm-blue mx-auto motion-safe:animate-spin" /> :
                projectPmId(data.project) !== panel.sessionId ? <p role="alert">{cn ? 'PM 绑定已变更，请重新打开会话。' : 'PM binding changed. Reopen the session.'}</p> :
                mode === 'progress' ? <>
                    <Progress data={data} stale={!!board.error || board.isPaused} select={id => switchMode('progress', id)} open={id => switchMode('ticket', id)} />
                    {!selected && <Button onClick={() => switchMode('input')}>{label('input')}</Button>}
                </> :
                mode === 'costs' ? <>
                    <TicketPicker data={data} select={id => switchMode('costs', id)} />
                    <Costs data={data} expanded />
                </> :
                mode === 'automation' ? <Automation level={data.project.automation} send={send} busy={busy} /> :
                mode === 'input' ? <NewTicket project={data.project} busy={busy} send={send} occupied={!!active} /> :
                mode === 'settings' ? <ProjectSettings project={data.project} busy={busy} send={send} /> :
                mode === 'team' ? <Team project={data.project} /> :
                mode === 'integrations' ? <Integrations data={data} busy={busy} send={send} token={command.data?.token} /> :
                !selected ? <Button onClick={() => switchMode('input')}>{label('input')}</Button> : <>
                    <TicketPicker data={data} select={id => switchMode(mode, id)} busy={busy} />
                    {mode === 'tests' ? selected.state !== 'inbox' ?
                        <p className="pm-muted text-sm">{cn ? '请选择待启动事项，启动后不能追加用例。' : 'Select an inbox item. Tests are locked after starting.'}</p> :
                        <AppendTests key={selected.id} ticket={selected.id} draft={panel.draft} send={send} busy={busy}
                            remaining={1600 - selected.tests.length - (selected.tests ? 1 : 0)} /> :
                        <Ticket key={selected.id + ':' + selected.state} ticket={selected} busy={busy} send={send}
                            project={data.project} recovery={data.recovery} settings={() => switchMode('settings')}
                            integrations={() => switchMode('integrations')}
                            refresh={() => void board.refetch()} refreshing={board.isFetching}
                            error={command.error?.message} command={command.variables} locked={!!active && active.id !== selected.id} />}
                </>}
        </div>
    </BottomDrawer>
}

export default function PmConsole({ panel, close }: Props) {
    const { api, baseUrl, token } = useAppContext()
    const { cn } = useCopy()
    const scope = getWorkbenchScope(baseUrl, token)
    const cache = useQueryClient()
    const bind = useMutation({
        mutationFn: () => api.createProject({ pmSessionId: panel.sessionId }),
        retry: false,
        onSuccess: async () => {
            await cache.invalidateQueries({ queryKey: queryKeys.session(panel.sessionId) })
            await cache.invalidateQueries({ queryKey: ['projects', scope] })
        }
    })
    const id = panel.project ?? bind.data?.id
    if (id) return <Controls panel={panel} close={close} scope={scope} id={id} />
    return <BottomDrawer open desktopDialog title={cn ? '绑定 PM 会话' : 'Bind PM session'} busy={bind.isPending}
        onOpenChange={open => { if (!open && !bind.isPending) close() }}>
        <div className="pm-ui grid gap-4">
            <p>{cn ? '使用当前会话管理所在目录的项目？系统会识别仓库，团队按需创建。默认由你批准代码修改。'
                : 'Use this chat to manage the project in this directory? Repositories are detected automatically. Edits require approval by default.'}</p>
            {bind.error && <p className="pm-danger" role="alert">{bind.error.message}</p>}
            <Button disabled={bind.isPending} onClick={() => bind.mutate()}>{cn ? '绑定当前会话' : 'Bind this session'}</Button>
        </div>
    </BottomDrawer>
}
