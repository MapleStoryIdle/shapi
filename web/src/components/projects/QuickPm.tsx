import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, RefreshCw, Send } from 'lucide-react'
import { historyEntry } from '@/components/session-details/history-search'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { usePmSend } from '@/hooks/mutations/usePmSend'
import { useAppContext } from '@/lib/app-context'
import { randomId } from '@/lib/randomId'
import PmConsole from './PmConsole'
import { useCopy } from './copy'

export default function QuickPm({ session, id, scope, close }: {
    session: string; id: string; scope: string; close: () => void
}) {
    const { api } = useAppContext()
    const { cn, label } = useCopy()
    const [draft, setDraft] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [sent, setSent] = useState<{ localId: string; at: number }>()
    const retry = useRef<{ text: string; localId: string } | undefined>(undefined)
    const log = useRef<HTMLDivElement>(null)
    const pm = usePmSend(session, id, async text => {
        const { session: current, pmProjectId } = await api.getSession(session)
        if (pmProjectId !== id || !current.active) throw new Error(cn ? 'PM 已离线或绑定已变更。' : 'PM offline or binding changed.')
        if (retry.current?.text !== text) retry.current = { text, localId: randomId() }
        const { localId } = retry.current
        await api.sendMessage(session, text, localId)
        retry.current = undefined
        setSent({ localId, at: Date.now() })
        void thread.refetch()
        return true
    }, true)
    const thread = useQuery({
        queryKey: ['project-pm-chat', scope, id, session],
        enabled: !pm.panel,
        gcTime: 0, retry: false,
        queryFn: async ({ signal }) => {
            const { messages } = await api.getMessages(session, { limit: 16, signal })
            return messages.flatMap(message => {
                const entry = historyEntry(message, 'managed')
                if (!entry?.text || entry.text.startsWith('SHAPI Project ·')) return []
                return [{ id: message.id, localId: message.localId, role: entry.role, text: entry.text.slice(0, 2000) }]
            }).slice(-6)
        },
        refetchInterval: query => {
            if (!sent || Date.now() - sent.at > 90000 || query.state.error) return false
            const lines = query.state.data ?? []
            const index = lines.findIndex(line => line.localId === sent.localId)
            return index >= 0 && lines.slice(index + 1).some(line => line.role === 'assistant') ? false : 4000
        },
        refetchIntervalInBackground: false
    })
    const latest = thread.data?.at(-1)
    useEffect(() => {
        if (log.current) log.current.scrollTop = log.current.scrollHeight
    }, [latest?.id, pm.panel])
    async function submit(text: string) {
        if (!text.trim() || busy) return
        setBusy(true)
        setError('')
        try {
            if (await pm.send(text.trim()) && draft === text) setDraft('')
        } catch (e) {
            setError(e instanceof Error ? e.message : cn ? '发送失败' : 'Send failed')
        } finally { setBusy(false) }
    }
    if (pm.panel) return <PmConsole panel={pm.panel} close={pm.close} />
    return <BottomDrawer open inputDialog desktopDialog title={cn ? '对话 PM' : 'Chat with PM'} busy={busy}
        onOpenChange={open => { if (!open && !busy) close() }}>
        <div className="pm-ui grid gap-3">
            <div className="flex items-center justify-between">
                <Link className="pm-blue inline-flex items-center gap-1 text-sm" to="/sessions/$sessionId" params={{ sessionId: session }}>
                    {cn ? '打开完整会话' : 'Full conversation'}<ArrowUpRight size={16} aria-hidden />
                </Link>
                <button className="pm-icon" aria-label={cn ? '刷新对话' : 'Refresh chat'} disabled={thread.isFetching}
                    onClick={() => void thread.refetch()}><RefreshCw size={16} aria-hidden /></button>
            </div>
            <div ref={log} role="log" className="grid max-h-[34dvh] gap-3 overflow-y-auto overscroll-contain">
                {thread.data?.map(line => <p key={line.id} className={'w-fit max-w-[90%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm leading-relaxed ' +
                    (line.role === 'user' ? 'justify-self-end bg-[var(--pm-tint)]' : 'bg-[var(--app-secondary-bg)]')}>
                    <strong className="pm-muted block text-xs">{line.role === 'user' ? cn ? '我' : 'Me' : 'PM'}</strong>
                    {line.text}
                </p>)}
                {thread.isLoading && <span className="pm-muted text-sm">{cn ? '读取会话…' : 'Loading…'}</span>}
            </div>
            <div className="flex flex-wrap gap-2">
                {(['ticket', 'costs', 'automation'] as const).map(key => <Button variant="outline" key={key}
                    disabled={busy} onClick={() => void submit('/pm ' + ({ ticket: 'tasks', costs: 'costs', automation: 'automation' })[key])}>
                    {label(key)}
                </Button>)}
            </div>
            <form className="pm-form" onSubmit={e => { e.preventDefault(); void submit(draft) }}>
                <textarea rows={3} className="pm-field" disabled={busy} maxLength={2400} value={draft}
                    aria-label={cn ? '给 PM 的消息' : 'Message PM'} onChange={e => setDraft(e.target.value)}
                    placeholder={cn ? '和 PM 聊聊，或输入「新建需求：…」' : 'Message PM or type “Create task: …”'} />
                {(error || thread.error) && <p className="pm-danger text-sm" role="alert">{error || thread.error?.message}</p>}
                {sent && !error && <span className="pm-muted text-sm" role="status">{cn ? '已发送到 PM 会话' : 'Sent to PM'}</span>}
                <Button className="gap-2" disabled={busy || !draft.trim()}><Send size={16} aria-hidden />{cn ? '发送' : 'Send'}</Button>
            </form>
        </div>
    </BottomDrawer>
}
