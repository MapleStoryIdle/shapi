import { AlarmClock, Ellipsis, Clock3, X } from 'lucide-react'
import { useState } from 'react'
import type { BriefDay, BriefItem, BriefSettings } from '@hapi/protocol/schemas'
import { BottomDrawer } from '@/components/ui/BottomDrawer'

function priority({ tag }: BriefItem) {
    if (/逾期|待批准|待回答/.test(tag)) return 0
    if (/中断|需处理|failed/.test(tag)) return 1
    if (/待核实|进行中/.test(tag)) return 3
    return 2
}

export function followUps(day: BriefDay, settings: BriefSettings) {
    if (!settings.sections.includes('pending')) return []
    const ding = settings.sections.includes('ding')
    return day.pending.filter(p => ding || !p.tag.startsWith('钉钉')).sort((a, b) => priority(a) - priority(b))
}

type Actions = {
    jump: (item: BriefItem, prefill?: boolean) => void
    dismiss: (item: BriefItem, value: 'later' | 'ignore') => void
}

export function BriefFocus({ items, compact, historical, actions }: {
    items: BriefItem[]
    compact?: boolean
    historical?: boolean
    actions?: Actions
}) {
    const [more, setMore] = useState(false)
    const [selected, select] = useState<string>()
    if (!items.length) return null
    const limit = compact ? 2 : 3
    const active = items.find(item => item.id === selected)
    const visible = more ? items : items.slice(0, limit)
    const title = historical ? '当时待办' : '优先跟进'
    const textClass = 'text-left text-[15px] font-medium leading-5 [overflow-wrap:anywhere]' + (historical ? '' : ' line-clamp-2')
    return <section aria-label={title} className="rounded-2xl bg-[color-mix(in_srgb,var(--app-badge-warning-bg)_45%,transparent)] px-4 pb-2 pt-3">
        <div className="flex items-center gap-2 text-[var(--app-badge-warning-text)]">
            <Clock3 size={16} aria-hidden />
            <h2 className="text-sm font-semibold">{title}</h2>
            <span className="text-sm font-semibold tabular-nums">{items.length} 项</span>
            {compact && items.length > limit && <span className="ml-auto text-xs">另有 {items.length - limit} 项</span>}
        </div>
        <ul className="mt-1 divide-y divide-[var(--app-divider)]">
            {visible.map(p => <li key={p.id} className={'flex items-center gap-2 ' + (compact ? 'py-1.5' : 'py-2')}>
                <div className="min-w-0 flex-1">
                    {actions && p.session
                        ? <button className={textClass + ' w-full hover:underline'} onClick={() => actions.jump(p)}>{p.text}</button>
                        : actions && !historical
                            ? <button className={textClass + ' w-full'} onClick={() => select(p.id)}>{p.text}</button>
                            : <p className={textClass}>{p.text}</p>}
                    {!compact && <p className="mt-1 text-xs text-[var(--app-hint)]">{p.tag}</p>}
                </div>
                {compact ? <span className="max-w-[35%] shrink-0 text-xs text-[var(--app-badge-warning-text)]">{p.tag}</span>
                    : actions && !historical && <div className="-mr-3 flex items-center">
                        {p.session && <button onClick={() => actions.jump(p, true)}
                            className="min-h-11 text-[13px] font-medium text-[var(--app-link)]">填入会话</button>}
                        <button aria-label={'更多操作：' + p.text} className="grid size-11 place-items-center text-[var(--app-hint)]"
                            onClick={() => select(p.id)}><Ellipsis size={19} /></button>
                    </div>}
            </li>)}
        </ul>
        {!compact && items.length > limit && <button className="min-h-10 w-full text-[13px] text-[var(--app-badge-warning-text)]"
            aria-expanded={more} onClick={() => setMore(!more)}>{more ? '收起' : '再看 ' + (items.length - limit) + ' 项'}</button>}
        {actions && active && <BottomDrawer open desktopDialog density="compact" title={active.tag} onOpenChange={open => { if (!open) select(undefined) }}>
            <p className="mb-3 text-sm leading-6 [overflow-wrap:anywhere]">{active.text}</p>
            {(['later', 'ignore'] as const).map(value => <button key={value} className="flex min-h-12 w-full items-center gap-3 border-t border-[var(--app-divider)] text-sm"
                onClick={() => { select(undefined); actions.dismiss(active, value) }}>
                {value === 'later' ? <><AlarmClock size={17} />明天再看</> : <><X size={17} />忽略</>}
            </button>)}
        </BottomDrawer>}
    </section>
}
