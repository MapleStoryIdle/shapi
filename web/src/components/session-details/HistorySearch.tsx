import { ChevronDown, ChevronRight, ChevronUp, Loader2, Search, X } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from '@/lib/use-translation'
import type { DecryptedMessage } from '@/types/api'
import {
    historyEntry,
    historyPattern,
    matchHistoryEntry,
    readHistoryContext,
    readHistoryPage,
    readNewerContext,
    readOlderContext,
    type HistoryContextWindow,
    type HistoryEntry,
    type HistoryFilter,
    type HistoryPage,
    type HistorySource
} from './history-search'
import type { JumpTarget, SessionDetailSource } from './types'

const FILTERS = ['all', 'user', 'assistant', 'code', 'files'] as const
const SEARCH_BATCH = 28
const ACTION = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]'

function useHistorySource(source: SessionDetailSource): HistorySource {
    const { api, kind, machineId, sessionId, path } = source
    return useMemo(() => ({ api, kind, machineId, sessionId, path }), [api, kind, machineId, sessionId, path])
}

function Status({ children, busy = false }: { children: string; busy?: boolean }) {
    return (
        <p role="status" className="flex min-h-11 items-center justify-center gap-2 px-3 py-2 text-center text-sm text-[var(--app-hint)]">
            {busy && <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />}
            {children}
        </p>
    )
}

function Highlight({ text, pattern }: { text: string; pattern: RegExp }) {
    const matches = [...text.matchAll(new RegExp(pattern.source, 'giu'))]
    let start = 0
    return <>
        {matches.map((match) => {
            const index = match.index
            const prefix = text.slice(start, index)
            start = index + match[0].length
            return <Fragment key={index}>{prefix}<mark className="rounded-sm bg-[color-mix(in_srgb,var(--app-link)_18%,transparent)] text-inherit">{match[0]}</mark></Fragment>
        })}
        {text.slice(start)}
    </>
}

function Metadata({ target }: { target: JumpTarget }) {
    const { t, locale } = useTranslation()
    return (
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--app-hint)]">
            {target.role && <span className="font-medium">{t(`historySearch.filter.${target.role}`)}</span>}
            {Number.isFinite(target.createdAt) && (
                <time dateTime={new Date(target.createdAt).toISOString()}>
                    {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(target.createdAt)}
                </time>
            )}
        </span>
    )
}

type SearchHit = { target: JumpTarget; excerpt: string }
type SearchPhase = 'pending' | 'batch' | 'error' | 'done'

function SearchResults({ source, query, filter, visible, onJump }: {
    source: HistorySource
    query: string
    filter: HistoryFilter
    visible: boolean
    onJump: (target: JumpTarget) => void
}) {
    const { t } = useTranslation()
    const [hits, setHits] = useState<SearchHit[]>([])
    const [phase, setPhase] = useState<SearchPhase>('pending')
    const pattern = useMemo(() => historyPattern(query), [query])
    const resumeAt = useRef<NonNullable<HistoryPage['before']> | undefined>(undefined)
    const hitIds = useRef(new Set<string>())
    const streamIds = useRef(new Set<string>())

    useEffect(() => {
        if (!visible || phase !== 'pending') return
        const controller = new AbortController()
        const { signal } = controller

        async function scan() {
            let added = 0
            try {
                do {
                    const { messages, before } = await readHistoryPage(source, resumeAt.current, signal)
                    if (signal.aborted) return
                    const found: SearchHit[] = []
                    for (const message of [...messages].reverse()) {
                        if (hitIds.current.has(message.id)) continue
                        const entry = historyEntry(message, source.kind)
                        if (!entry) continue
                        if (entry.streamId) {
                            if (streamIds.current.has(entry.streamId)) continue
                            streamIds.current.add(entry.streamId)
                        }
                        const excerpt = matchHistoryEntry(entry, pattern, filter, source.path)
                        if (!excerpt) continue
                        hitIds.current.add(entry.id)
                        const { id, createdAt, role, historyPosition, streamId } = entry
                        found.push({ excerpt, target: {
                            id, createdAt, role, historyPosition, streamId,
                            text: excerpt.replace(/^…|…$/g, '')
                        } })
                    }
                    if (found.length) setHits((previous) => [...previous, ...found])
                    added += found.length
                    if (!before) {
                        setPhase('done')
                        return
                    }
                    resumeAt.current = before
                } while (added < SEARCH_BATCH)
                setPhase('batch')
            } catch {
                if (!signal.aborted) setPhase('error')
            }
        }

        const timer = window.setTimeout(() => { void scan() }, resumeAt.current ? 0 : 240)
        return () => {
            window.clearTimeout(timer)
            controller.abort()
        }
    }, [source, pattern, filter, visible, phase])

    return (
        <div>
            {hits.length > 0 && (
                <ul className="divide-y divide-[var(--app-border)]">
                    {hits.map(({ target, excerpt }) => (
                        <li key={target.id}>
                            <button type="button" className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-2.5 text-left hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]" onClick={() => onJump(target)}>
                                <span className="min-w-0 flex-1">
                                    <Metadata target={target} />
                                    <span className="mt-1 block text-sm [overflow-wrap:anywhere]"><Highlight text={excerpt} pattern={pattern} /></span>
                                </span>
                                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-[var(--app-hint)]" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {phase === 'pending' && <Status busy>{t('historySearch.searching')}</Status>}
            {phase === 'done' && hits.length === 0 && <Status>{t('historySearch.noResults')}</Status>}
            {phase === 'error' && (
                <div className="text-center">
                    <Status>{t('historySearch.failed')}</Status>
                    <button type="button" className={ACTION} onClick={() => setPhase('pending')}>{t('historySearch.retry')}</button>
                </div>
            )}
            {phase === 'batch' && (
                <div className="pt-2 text-center">
                    <button type="button" className={ACTION} onClick={() => setPhase('pending')}>
                        <ChevronDown aria-hidden="true" className="size-4" />{t('historySearch.moreMatches')}
                    </button>
                </div>
            )}
        </div>
    )
}

function SearchPanel({ source, onJump, visible }: {
    source: SessionDetailSource
    onJump: (target: JumpTarget) => void
    visible: boolean
}) {
    const { t } = useTranslation()
    const [value, setValue] = useState('')
    const [filter, setFilter] = useState<HistoryFilter>('all')
    const field = useRef<HTMLInputElement>(null)
    const query = value.trim()
    const requestSource = useHistorySource(source)

    return (
        <section className="min-w-0 space-y-2">
            <div className="flex min-h-11 min-w-0 items-center rounded-xl border border-[var(--app-border)] bg-[var(--app-subtle-bg)] pl-3 focus-within:border-[var(--app-link)]">
                <Search aria-hidden="true" className="size-4 shrink-0 text-[var(--app-hint)]" />
                <input
                    ref={field}
                    type="search"
                    autoFocus
                    aria-label={t('historySearch.placeholder')}
                    placeholder={t('historySearch.placeholder')}
                    autoComplete="off"
                    enterKeyHint="search"
                    className="min-h-11 min-w-0 flex-1 bg-transparent px-2 text-base outline-none placeholder:text-[var(--app-hint)] [&::-webkit-search-cancel-button]:hidden"
                    maxLength={200}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                />
                {value && (
                    <button type="button" aria-label={t('historySearch.clear')} className="flex size-11 shrink-0 items-center justify-center rounded-lg text-[var(--app-hint)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]" onClick={() => {
                        setValue('')
                        field.current?.focus()
                    }}>
                        <X aria-hidden="true" className="size-4" />
                    </button>
                )}
            </div>
            <div role="group" aria-label={t('historySearch.filters')} className="flex flex-wrap gap-1">
                {FILTERS.map((choice) => (
                    <button
                        key={choice}
                        type="button"
                        aria-pressed={filter === choice}
                        className={`min-h-11 min-w-11 rounded-xl px-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-[var(--app-link)] ${filter === choice ? 'bg-[var(--app-subtle-bg)] text-[var(--app-link)]' : 'text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)]'}`}
                        onClick={() => setFilter(choice)}
                    >{t(`historySearch.filter.${choice}`)}</button>
                ))}
            </div>
            {query && <SearchResults key={JSON.stringify([query, filter])} source={requestSource} query={query} filter={filter} visible={visible} onJump={onJump} />}
        </section>
    )
}

export function HistorySearch(props: {
    source: SessionDetailSource
    onJump: (target: JumpTarget) => void
    visible?: boolean
}) {
    return <SearchPanel key={props.source.scope} source={props.source} onJump={props.onJump} visible={props.visible ?? true} />
}

function contextEntries(messages: readonly DecryptedMessage[], kind: HistorySource['kind'], target: JumpTarget): HistoryEntry[] {
    const seenStreams = new Set<string>()
    // Preserve the exact hit even if the surrounding window has a later snapshot.
    if (target.streamId) seenStreams.add(target.streamId)
    const entries: HistoryEntry[] = []
    for (const message of [...messages].reverse()) {
        // Native history IDs encode positions; a rewritten file may reuse the
        // position for different content. In that case keep the saved preview.
        if (kind === 'native' && message.id === target.id && message.createdAt !== target.createdAt) continue
        // MCP history jumps mark the exact event, without indexing or rendering its raw payload.
        if (message.id === target.id && target.anchor?.startsWith('tool-call:') && target.text) {
            entries.push({ ...target, role: 'assistant', text: target.text, files: [] })
            continue
        }
        const entry = historyEntry(message, kind)
        if (!entry) continue
        if (entry.streamId) {
            if (entry.id !== target.id && seenStreams.has(entry.streamId)) continue
            seenStreams.add(entry.streamId)
        }
        entries.push(entry)
    }
    return entries.reverse()
}

function ContextRows({ source, target }: { source: SessionDetailSource; target: JumpTarget }) {
    const requestSource = useHistorySource(source)
    const { t } = useTranslation()
    const [windowPage, setWindowPage] = useState<HistoryContextWindow | null>(null)
    const [direction, setDirection] = useState<'initial' | 'older' | 'newer' | null>('initial')
    const [failed, setFailed] = useState(false)
    const focus = useRef<HTMLElement>(null)

    useEffect(() => {
        if (!direction) return
        const controller = new AbortController()
        const { signal } = controller
        async function load() {
            try {
                if (direction === 'older' && windowPage?.before) {
                    const older = await readOlderContext(requestSource, windowPage.before, signal)
                    if (signal.aborted) return
                    const ids = new Set(windowPage.messages.map(({ id }) => id))
                    setWindowPage({ ...windowPage, ...older, messages: [...older.messages.filter(({ id }) => !ids.has(id)), ...windowPage.messages] })
                } else if (direction === 'newer' && windowPage?.after) {
                    const newer = await readNewerContext(requestSource, windowPage.after, signal)
                    if (signal.aborted) return
                    const ids = new Set(windowPage.messages.map(({ id }) => id))
                    setWindowPage({ ...windowPage, after: newer.after, messages: [...windowPage.messages, ...newer.messages.filter(({ id }) => !ids.has(id))] })
                } else {
                    const loaded = await readHistoryContext(requestSource, target, signal)
                    if (signal.aborted) return
                    setWindowPage(loaded)
                }
                setFailed(false)
            } catch {
                if (signal.aborted) return
                setFailed(true)
            }
            setDirection(null)
        }
        void load()
        return () => controller.abort()
    }, [requestSource, target, direction, windowPage])

    const localIndex = source.messages.findIndex(({ id }) => id === target.id)
    const local = localIndex >= 0 ? source.messages.slice(Math.max(0, localIndex - 8), localIndex + 9) : []
    const entries = contextEntries(windowPage?.messages.length ? windowPage.messages : local, source.kind, target)
    const hasExact = entries.some(({ id }) => id === target.id)

    useEffect(() => {
        if (hasExact) focus.current?.scrollIntoView?.({ block: 'nearest' })
    }, [hasExact])

    return (
        <section aria-label={t('historySearch.context')} className="min-w-0 space-y-2">
            {windowPage?.before && (
                <button type="button" disabled={direction !== null} className={`${ACTION} w-full disabled:opacity-50`} onClick={() => setDirection('older')}>
                    <ChevronUp aria-hidden="true" className="size-4" />{t('historySearch.older')}
                </button>
            )}
            {entries.map((entry) => {
                const selected = entry.id === target.id
                return (
                    <article key={entry.id} ref={selected ? focus : null} aria-current={selected ? 'true' : undefined}
                        className={`min-w-0 rounded-xl border px-3 py-2.5 ${selected ? 'border-[var(--app-link)] bg-[var(--app-subtle-bg)]' : 'border-[var(--app-border)]'}`}>
                        <Metadata target={entry} />
                        {entry.text && <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{entry.text}</p>}
                        {entry.files.map((file, index) => <p key={`${file}:${index}`} className="mt-1 text-sm [overflow-wrap:anywhere]">{file}</p>)}
                    </article>
                )
            })}
            {!hasExact && target.text && (
                <article aria-current="true" className="min-w-0 rounded-xl border border-[var(--app-link)] bg-[var(--app-subtle-bg)] px-3 py-2.5">
                    <Metadata target={target} />
                    <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{target.text}</p>
                </article>
            )}
            {windowPage?.after && (
                <button type="button" disabled={direction !== null} className={`${ACTION} w-full disabled:opacity-50`} onClick={() => setDirection('newer')}>
                    <ChevronDown aria-hidden="true" className="size-4" />{t('historySearch.newer')}
                </button>
            )}
            {direction !== null && <Status busy>{t('historySearch.loadingContext')}</Status>}
            {failed && !direction && (
                <div className="text-center">
                    <Status>{t('historySearch.failedContext')}</Status>
                    {!windowPage && <button type="button" className={ACTION} onClick={() => setDirection('initial')}>{t('historySearch.retry')}</button>}
                </div>
            )}
            {!failed && !direction && !hasExact && <Status>{t('historySearch.unavailableContext')}</Status>}
        </section>
    )
}

export function HistoryContext(props: { source: SessionDetailSource; target: JumpTarget }) {
    return <ContextRows key={JSON.stringify([props.source.scope, props.target.id])} {...props} />
}
