import { zenDailySummary } from '@hapi/protocol/schemas'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import type { BriefDay, BriefSettings } from '@hapi/protocol/schemas'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useAppContext } from '@/lib/app-context'
import { BriefFocus, followUps } from './BriefFocus'
import { BriefUnread, useBrief } from './useBrief'

function quiet() {
    return document.visibilityState === 'visible'
        && !document.activeElement?.matches('textarea,input,select,[contenteditable=true]')
        && !document.querySelector('[role=dialog],[role=alertdialog],[aria-modal=true],[data-slot=drawer-content]')
}

export function BriefReminder({ children }: { children: ReactNode }) {
    const { api } = useAppContext()
    const { query, action } = useBrief(undefined, true)
    const { data } = query
    const path = useRouterState({ select: state => state.location.pathname })
    const navigate = useNavigate()
    const [open, show] = useState<{ brief: BriefDay; settings: BriefSettings }>()
    const trying = useRef(false)
    const current = useRef({ api, path })
    current.current = { api, path }
    const { mutate } = action
    useEffect(() => {
        if (!data?.eligible || path === '/sessions/new'
            || (!['/', '/sessions', '/sessions/'].includes(path) && !/^\/sessions\/[^/]+$/.test(path))) return
        const claim = () => {
            if (trying.current || !quiet()) return
            trying.current = true
            mutate({ action: 'claim', day: data.yesterday }, {
                onSuccess: v => {
                    const brief = v.days.find(d => d.day === v.yesterday)
                    if (brief && v.claimed && quiet() && current.current.api === api && current.current.path === path) {
                        show({ brief, settings: v.settings })
                    }
                },
                onSettled: () => { trying.current = false }
            })
        }
        const first = setTimeout(claim, 900)
        const retry = setInterval(claim, 12000)
        document.addEventListener('visibilitychange', claim)
        return () => {
            clearTimeout(first)
            clearInterval(retry)
            document.removeEventListener('visibilitychange', claim)
        }
    }, [api, path, data?.eligible, data?.yesterday, mutate])
    useEffect(() => { show(undefined) }, [api, path])
    const d = open?.brief
    const close = () => {
        show(undefined)
        if (d) mutate({ action: 'read', day: d.day })
    }
    return <BriefUnread.Provider value={!!data?.unread}>
        {children}
        {open && <BottomDrawer open density="compact" desktopDialog title={'昨日简报 · ' + open.brief.day.slice(5)}
            onOpenChange={value => { if (!value) close() }}>
            <BriefPreview day={open.brief} settings={open.settings} />
            <button className="mt-3 min-h-11 w-full rounded-xl bg-[var(--app-button)] text-sm font-medium text-[var(--app-button-text)]"
                onClick={() => { close(); void navigate({ to: '/daily' }) }}>查看日报</button>
        </BottomDrawer>}
    </BriefUnread.Provider>
}

export function BriefPreview({ day, settings }: { day: BriefDay; settings: BriefSettings }) {
    const show = (key: BriefSettings['sections'][number]) => settings.sections.includes(key)
    const pending = followUps(day, settings)
    const summary = !settings.dwsAi || show('ding') ? day.ai?.summary : undefined
    const candidates = [
        ...show('projects') ? day.projects.flatMap(p => p.items.slice(0, 1).map(item => ({ ...item, tag: p.name }))) : [],
        ...show('ding') ? day.ding?.items ?? [] : [],
        ...show('automation') ? day.automation : []
    ]
    const highlights = candidates.filter(p => !pending.some(v => v.id === p.id || v.text === p.text)).slice(0, 2)
    const learning = [
        show('learning') && day.learning.rules ? '夜间整理 ' + day.learning.rules + ' 条' : '',
        show('prompts') && day.prompts.length ? day.prompts.length + ' 条提示词可保存' : ''
    ].filter(Boolean).join(' · ')

    return <div className="space-y-3 text-sm">
        <BriefFocus items={pending} compact />
        {day.zentao && <p className="text-sm">{zenDailySummary(day.zentao)}</p>}
        {summary ? <p className="line-clamp-3 leading-6 [overflow-wrap:anywhere]">{summary}</p> : highlights.length > 0 &&
            <section className="space-y-2">
                <h2 className="font-semibold">昨日进展</h2>
                {highlights.map(p => <div key={p.id} className="flex items-baseline gap-3 leading-5">
                    <span className="w-[4.5em] shrink-0 truncate text-[13px] text-[var(--app-hint)]">{p.tag}</span>
                    <p className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{p.text}</p>
                </div>)}
            </section>}
        {learning && <p className="border-t border-[var(--app-divider)] pt-2 text-[13px] text-[var(--app-hint)]">{learning}</p>}
        {!pending.length && !highlights.length && !day.zentao && !summary && !learning && <p>昨日日报已生成</p>}
    </div>
}
