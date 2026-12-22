import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react'
import { ChevronRight, Table2 } from 'lucide-react'
import type { DataCard, DataImport } from '@hapi/protocol/schemas'
import { useOptionalHappyChatContext } from '@/components/AssistantChat/context'
import { I18nContext } from '@/lib/i18n-context'
import { panel, useWords } from './common'

export const Viewer = lazy(() => import('./Viewer'))

export function DataMessage({ id }: { id: string }) {
    const ctx = useOptionalHappyChatContext()
    const [card, setCard] = useState<DataCard>()
    const [failed, fail] = useState(false)
    const [open, setOpen] = useState(false)
    const [drill, setDrill] = useState<string>()
    const ref = useRef<HTMLDivElement>(null)
    const w = useWords()
    const api = ctx?.api
    useEffect(() => {
        const node = ref.current
        if (!node || !api) return
        const controller = new AbortController()
        const load = () => {
            void api.getDataView(id, controller.signal).then(value => {
                if (!controller.signal.aborted) setCard(value)
            }).catch(() => { if (!controller.signal.aborted) fail(true) })
        }
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
                observer.disconnect()
                load()
            }
        }, { rootMargin: '300px' })
        observer.observe(node)
        return () => { observer.disconnect(); controller.abort() }
    }, [api, id])
    const show = (label?: string) => { setDrill(label); setOpen(true) }
    const max = Math.max(1, ...(card?.preview.map(p => Math.abs(p.value)) ?? []))
    return <div ref={ref} className={panel + ' my-2 w-full max-w-xl overflow-hidden text-sm'} onClick={e => e.stopPropagation()}>
        {!card ? <div className="p-3 text-[var(--app-hint)]">{failed ? w('数据已过期或无法读取', 'Data expired or unavailable') : w('数据视图…', 'Data view…')}</div> : <>
            <button type="button" onClick={() => show()} className="flex min-h-12 w-full items-center gap-2 px-3 text-left">
                <Table2 className="size-4 shrink-0 text-[var(--app-link)]" />
                <strong className="min-w-0 flex-1 truncate">{card.title}</strong>
                <ChevronRight className="size-4 text-[var(--app-hint)]" />
            </button>
            {!!card.metrics?.length && <div className="grid grid-cols-2 gap-2 px-3 pb-2 sm:flex sm:justify-between">
                {card.metrics.map((m, i) => <div key={i} className="min-w-0"><span className="block truncate text-xs text-[var(--app-hint)]">{m.label}</span><strong className="block truncate text-lg tabular-nums">{m.value}</strong></div>)}
            </div>}
            {card.preview.map(p => <button key={p.label} type="button" onClick={() => show(p.label)}
                className="flex min-h-10 w-full items-center gap-3 px-3 text-left hover:bg-[var(--app-subtle-bg)]">
                <span className="w-[30%] truncate">{p.label || '—'}</span>
                <span className="flex-1"><span className="block h-2 rounded-full bg-[var(--app-link)]" style={{ width: Math.abs(p.value) / max * 100 + '%' }} /></span>
                <span className="max-w-[28%] truncate tabular-nums">{p.value.toLocaleString()}</span>
            </button>)}
            {!card.preview.length && <p className="truncate px-3 text-[var(--app-hint)]">{card.columns.slice(0, 5).join(' · ')}</p>}
            <button type="button" onClick={() => show()} className="flex min-h-11 w-full items-center justify-between gap-2 px-3 text-xs text-[var(--app-hint)]">
                <span>{card.count}{(card.totalRows ?? 0) > card.count && ' / ' + card.totalRows + w('（样本）', ' sample')} {w('条', 'rows')} · {new Date(card.createdAt).toLocaleString()}</span>
                <span className="shrink-0 text-[var(--app-link)]">{w('查看详情', 'Open')}</span>
            </button>
            {open && <Suspense><Viewer card={card} drill={drill} close={() => setOpen(false)} /></Suspense>}
        </>}
    </div>
}

// Older messages remain untouched. The viewer parses locally only after a click.
export function DataButton({ code, language, table }: { code?: string; language?: string; table?: boolean }) {
    const [input, setInput] = useState<DataImport>()
    const i18n = useContext(I18nContext)
    if (!i18n) return null
    const { t } = i18n
    const text = code?.trim() ?? ''
    const json = text.startsWith('{') && text.endsWith('}') || text.startsWith('[') && text.endsWith(']')
    const csv = language?.toLowerCase() === 'csv' || (!json && (!language || /^(text|plain|unknown)$/i.test(language)) && /^[^,\n]+,[^\n]+\n[^,\n]+,/.test(text))
    if (!table && !csv && !json) return null
    return <>
        <button type="button" title={t('dataView.title')} aria-label={t('dataView.title')}
            className="inline-grid size-8 shrink-0 place-items-center rounded-lg text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)]"
            onClick={event => {
                event.stopPropagation()
                if (table) {
                    const el = event.currentTarget.parentElement?.querySelector('table')
                    if (!el) return
                    const rows = Array.from(el.rows, row => Array.from(row.cells, c => c.innerText ?? c.textContent ?? ''))
                    const [head, ...body] = rows
                    if (!head) return
                    const keys = head.map((key, i) => key && head.indexOf(key) === i ? key : '#' + (i + 1))
                    const source = JSON.stringify(body.map(row => Object.fromEntries(keys.map((key, i) => [key, row[i] ?? '']))))
                    setInput({ title: 'Markdown', format: 'json', source })
                } else if (code) setInput({ title: csv ? 'CSV' : 'JSON', format: csv ? 'csv' : 'json', source: code })
            }}>
            <Table2 className="size-4" aria-hidden />
        </button>
        {input && <Suspense><Viewer input={input} close={() => setInput(undefined)} /></Suspense>}
    </>
}
