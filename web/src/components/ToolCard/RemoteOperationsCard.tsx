import { useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronRight, CircleDashed, LoaderCircle, X } from 'lucide-react'
import type { RemoteTarget } from '@hapi/protocol/remoteCommand'
import type { ToolCallBlock } from '@/chat/types'
import type { ToolGroupBlock } from '@/chat/toolGroups'
import { RemoteServerIcon } from '@/components/SessionOperation'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { OperationHistory, type Filter } from './OperationHistory'
import { RemoteHostAddresses } from './RemoteHostAddresses'
import { TerminalExecutionDrawer } from './TerminalExecutionDrawer'
import { getTerminalCommandIntent, getTerminalCommandIntentTitle } from './terminalCommandIntent'
import { formatTerminalExecutionDuration, getTerminalExecutionMeta, getTerminalExecutionState, terminalStateLabel } from './terminalExecution'

function describe(block: ToolCallBlock) {
    const details = getTerminalExecutionMeta(block)
    return { state: getTerminalExecutionState(block, details), duration: formatTerminalExecutionDuration(details.durationMs) }
}
const states = new WeakMap<ToolCallBlock, ReturnType<typeof describe>>()
function status(block: ToolCallBlock) {
    const cached = states.get(block)
    if (cached) return cached
    const value = describe(block)
    states.set(block, value)
    return value
}

function commandLabel(block: ToolCallBlock, target: RemoteTarget, t: ReturnType<typeof useTranslation>['t']) {
    const intent = getTerminalCommandIntent(block.tool.input)
    const action = intent?.kind === 'remote-command' ? intent.action : intent
    return target.activity ? t('remote.' + target.activity)
        : target.mode === 'execute' && action && action.kind !== 'orchestration' && action.kind !== 'skill-script'
            ? getTerminalCommandIntentTitle(action, t) : t('remote.' + target.mode)
}

function CommandRow({ block, target, select, count, history }: {
    block: ToolCallBlock; target: RemoteTarget; select: () => void; count?: number; history?: boolean
}) {
    const { t } = useTranslation()
    const { state, duration } = status(block)
    const label = useMemo(() => commandLabel(block, target, t), [block, target, t])
    const Icon = state === 'failed' ? X : state === 'completed' ? Check : state === 'running' ? LoaderCircle : CircleDashed
    return (
        <button type="button" onClick={select}
            className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] hover:bg-[var(--app-subtle-bg)]">
            {history && <span className="text-[11px] tabular-nums text-[var(--app-hint)]">
                {new Date(block.tool.startedAt ?? block.createdAt).toTimeString().slice(0, 8)}
            </span>}
            <span role="img" aria-label={terminalStateLabel(state, t)} className={cn('shrink-0 text-[var(--app-hint)]',
                state === 'completed' && 'text-[var(--app-badge-success-text)]',
                state === 'failed' && 'text-[var(--app-badge-error-text)]', state === 'running' && 'remote-operation-active')}>
                <Icon size={15} aria-hidden strokeWidth={2.3} className={state === 'running' ? 'motion-safe:animate-spin' : undefined} />
            </span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {count && count > 1 ? <span className="text-xs text-[var(--app-hint)]">× {count}</span> : null}
            <span className="shrink-0 text-xs tabular-nums text-[var(--app-hint)]">
                {state === 'running' || state === 'pending' ? terminalStateLabel(state, t) : duration}
            </span>
            <ChevronRight size={13} aria-hidden className="shrink-0 text-[var(--app-hint)] opacity-60" />
        </button>
    )
}

type Targets = Map<string, RemoteTarget>
type History = { host?: string; filter: Filter }
const hostPageSize = 8

function isRunning(block: ToolCallBlock) {
    const { state } = status(block)
    return state === 'running' || state === 'pending'
}

function commandKey(block: ToolCallBlock) {
    const input = block.tool.input as { command?: unknown; cmd?: unknown; cwd?: unknown; workdir?: unknown } | null
    const command = typeof input === 'string' ? input : input?.command ?? input?.cmd
    return command ? JSON.stringify([block.tool.name, command, input?.cwd ?? input?.workdir, status(block).state]) : block.id
}

// Only fold consecutive identical commands with the same outcome. The newest
// execution represents each run; history always retains every original call.
function preview(blocks: ToolCallBlock[]) {
    const rows: { block: ToolCallBlock; count: number }[] = []
    let previous: string | undefined
    for (let i = blocks.length - 1; i >= 0; i--) {
        const block = blocks[i]!
        const key = commandKey(block)
        if (key === previous) rows[rows.length - 1]!.count++
        else if (rows.length === 5) break
        else rows.push({ block, count: 1 })
        previous = key
    }
    return rows.reverse()
}

export function remoteState(block: ToolCallBlock) {
    return status(block).state
}

type HistoryRows = { blocks: ToolCallBlock[]; targets: Targets; select: (id: string) => void }

function CommandRows({ blocks, targets, select }: HistoryRows) {
    return blocks.map(block => <CommandRow key={block.id} history block={block}
        target={targets.get(block.id)!} select={() => select(block.id)} />)
}

function ServerHistory({ host, address, blocks, targets, select, initialLimit }: HistoryRows & {
    host: string; address: ReactNode; initialLimit: number
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(true)
    const [limit, setLimit] = useState(initialLimit)
    return <section aria-label={host} data-remote-host={host} className="mb-2">
        <div className="relative flex min-h-10 items-center gap-2 rounded-lg bg-[color-mix(in_srgb,var(--app-fg)_5%,transparent)] px-2 py-1">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 pl-5 font-mono text-xs">
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
                    className="-ml-5 flex min-h-8 min-w-0 items-center gap-1.5 break-all text-left font-semibold before:absolute before:inset-0">
                    <ChevronRight size={14} aria-hidden className={cn('shrink-0 text-[var(--app-hint)]', open && 'rotate-90')} />
                    {host}
                </button>
                {address}
            </div>
            <span className="shrink-0 text-xs text-[var(--app-hint)]">{t('remote.commands', { n: blocks.length })}</span>
        </div>
        {open && <>
            <CommandRows blocks={blocks.slice(0, limit)} targets={targets} select={select} />
            {blocks.length > limit && <button type="button" className="min-h-10 w-full text-xs text-[var(--app-link)]"
                onClick={() => setLimit(n => n + 20)}>{t('remote.more')}</button>}
        </>}
    </section>
}

function ServerGroups({ blocks, targets, select }: HistoryRows) {
    // The filtered list is newest first. Map insertion order puts the most
    // recently active server first and preserves descending order within it.
    const groups = useMemo(() => {
        const result = new Map<string, ToolCallBlock[]>()
        for (const block of blocks) {
            const host = targets.get(block.id)!.host
            const rows = result.get(host)
            if (rows) rows.push(block)
            else result.set(host, [block])
        }
        return result
    }, [blocks, targets])
    if (!groups.size) return null
    // Give each host room on the first page, with at most 20 command rows.
    const initialLimit = Math.min(5, Math.floor(20 / Math.min(hostPageSize, groups.size)))
    return <RemoteHostAddresses hosts={[...groups.keys()]}>
        {(host, address) => <ServerHistory host={host} address={address} initialLimit={initialLimit}
            blocks={groups.get(host)!} targets={targets} select={select} />}
    </RemoteHostAddresses>
}

function CommandHistory({ blocks, targets, history, close, select }: HistoryRows & {
    history: History; close: () => void
}) {
    const { t } = useTranslation()
    const singleHost = useMemo(() => {
        if (history.host) return history.host
        const first = blocks[0] && targets.get(blocks[0].id)?.host
        return first && blocks.every(block => targets.get(block.id)?.host === first) ? first : undefined
    }, [history.host, blocks, targets])
    return <OperationHistory blocks={blocks} kind="remote" initialFilter={history.filter} state={remoteState}
        close={close} title={t('remote.title')} grouped={!singleHost}
        subtitle={singleHost ? () => <RemoteHostAddresses hosts={[singleHost]} /> : undefined}>
        {(visible, filter) => singleHost
            ? <CommandRows blocks={visible} targets={targets} select={select} />
            : <ServerGroups key={filter} blocks={visible} targets={targets} select={select} />}
    </OperationHistory>
}

type Host = { blocks: ToolCallBlock[]; failed: number; running: boolean }

function HostHeading({ host, entry, open, toggle, errors }: {
    host: string; entry: Host; open: boolean; toggle: () => void; errors: () => void
}) {
    const { t } = useTranslation()
    return <div className="flex items-center gap-2 px-2 text-xs">
        <button type="button" aria-expanded={open} className="flex min-h-9 min-w-0 flex-1 items-center gap-1 text-left" onClick={toggle}>
            <ChevronRight size={12} className={cn('shrink-0', open && 'rotate-90')} />
            <span className={cn('break-all font-mono', entry.running && 'remote-operation-active')}>{host}</span>
        </button>
        {entry.failed > 0 && <button type="button" className="min-h-9 shrink-0 text-amber-600 dark:text-amber-400"
            onClick={errors}>{t('remote.failed', { n: entry.failed })}</button>}
        <span className="shrink-0 text-[var(--app-hint)]">{t('remote.commands', { n: entry.blocks.length })}</span>
    </div>
}

function HostPreview({ entry, targets, select, show }: {
    entry: Host; targets: Targets; select: (id: string) => void; show: (filter: Filter) => void
}) {
    const { t } = useTranslation()
    const rows = useMemo(() => preview(entry.blocks), [entry.blocks])
    return <>
        {rows.map(({ block, count }) => <CommandRow key={block.id} block={block} target={targets.get(block.id)!}
            count={count} select={() => select(block.id)} />)}
        {entry.blocks.length > rows.length && <button type="button" className="flex min-h-10 items-center gap-1 pl-8 text-xs text-[var(--app-link)]"
            onClick={() => show('all')}>{t('remote.allCommands', { n: entry.blocks.length })}<ChevronRight size={13} /></button>}
    </>
}

function RemoteDetail({ block, target, close }: { block: ToolCallBlock; target: RemoteTarget; close: () => void }) {
    const { t } = useTranslation()
    return <TerminalExecutionDrawer block={block} open title={commandLabel(block, target, t)}
        subtitle={<RemoteHostAddresses hosts={[target.host]} />}
        onOpenChange={open => { if (!open) close() }} />
}

export function RemoteTurnHistory({ blocks, targets, close }: {
    blocks: ToolCallBlock[]; targets: Targets; close: () => void
}) {
    const [selected, setSelected] = useState<string | null>(null)
    const current = selected ? blocks.find(block => block.id === selected) : null
    return <>
        <CommandHistory blocks={blocks} targets={targets} history={{ filter: 'all' }} close={close} select={setSelected} />
        {current && <RemoteDetail block={current} target={targets.get(current.id)!} close={() => setSelected(null)} />}
    </>
}

export function RemoteOperationsCard({ group, targets }: { group: ToolGroupBlock; targets: Targets }) {
    const { t } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    const [selected, setSelected] = useState<string | null>(null)
    const [history, setHistory] = useState<History | null>(null)
    const [choice, setChoice] = useState<string | null | undefined>()
    const [hostLimit, setHostLimit] = useState(hostPageSize)
    const { hosts, failed, activeHost } = useMemo(() => {
        const hosts = new Map<string, Host>()
        let failed = 0, activeHost: string | undefined
        for (const block of group.tools) {
            const host = targets.get(block.id)!.host
            const entry = hosts.get(host) ?? { blocks: [] as ToolCallBlock[], failed: 0, running: false }
            entry.blocks.push(block)
            if (status(block).state === 'failed') { failed++; entry.failed++ }
            if (isRunning(block)) { entry.running = true; activeHost = host }
            hosts.set(host, entry)
        }
        return { hosts, failed, activeHost }
    }, [group.tools, targets])
    const current = selected ? group.tools.find(tool => tool.id === selected) : null
    const currentTarget = current && targets.get(current.id)
    const errorColor = failed === group.tools.length ? 'text-[var(--app-badge-error-text)]' : 'text-amber-600 dark:text-amber-400'
    const compact = hosts.size > 1 && group.tools.length > 5
    const fallback = activeHost ?? targets.get(group.lastToolId)?.host
    const opened = choice === undefined ? fallback : choice
    const names = Array.from(hosts.keys())
    if (fallback && names.indexOf(fallback) >= hostLimit) names.unshift(...names.splice(names.indexOf(fallback), 1))
    const historyHost = history?.host ?? (hosts.size === 1 ? names[0] : undefined)
    return (
        <section data-remote-operations className="w-full min-w-0 max-w-[32rem] overflow-hidden rounded-2xl border border-[var(--app-divider)] bg-[var(--app-bg)] text-[var(--app-fg)]">
            <div className="flex items-center gap-1 px-3 text-[13px] hover:bg-[var(--app-subtle-bg)]">
                <button type="button" aria-expanded={expanded} onClick={() => {
                    setExpanded(!expanded)
                    setChoice(undefined)
                    setHostLimit(hostPageSize)
                }} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
                    <span className={activeHost ? 'remote-operation-active' : failed ? errorColor : 'text-[var(--app-hint)]'}>
                        <RemoteServerIcon active={!!activeHost} />
                    </span>
                    <span className="shrink-0 font-medium">{t('remote.title')}</span>
                    <span className="min-w-0 flex-1 truncate text-[var(--app-hint)]">
                        {hosts.size === 1 ? (!expanded && names[0]) : t('remote.hosts', { n: hosts.size })}
                    </span>
                    <span className="shrink-0 text-xs text-[var(--app-hint)]">{t('remote.commands', { n: group.tools.length })}</span>
                    <ChevronRight size={15} aria-hidden className={cn('shrink-0 text-[var(--app-hint)]', expanded && 'rotate-90')} />
                </button>
                {failed > 0 && <button type="button" className={cn('min-h-10 shrink-0 px-1 text-xs', errorColor)}
                    onClick={() => setHistory({ filter: 'errors' })}>{t('remote.failed', { n: failed })}</button>}
            </div>
            {expanded && <div className="border-t border-[var(--app-divider)] px-2 pb-1">
                {group.needsOlderHistory && <div className="px-2 pt-2 text-xs text-[var(--app-hint)]">{t('remote.partial')}</div>}
                {names.slice(0, hostLimit).map(host => {
                    const entry = hosts.get(host)!
                    const open = !compact || opened === host
                    return <div key={host} className="border-b border-[var(--app-divider)] py-1 last:border-none">
                        {compact ? <HostHeading host={host} entry={entry} open={open} toggle={() => setChoice(open ? null : host)}
                            errors={() => setHistory({ host, filter: 'errors' })} />
                            : <div className="break-all px-2 pt-1 font-mono text-xs text-[var(--app-hint)]">{host}</div>}
                        {open && <HostPreview entry={entry} targets={targets} select={setSelected} show={filter => setHistory({ host, filter })} />}
                    </div>
                })}
                {hosts.size > hostLimit && <button type="button" className="min-h-10 w-full text-xs text-[var(--app-link)]"
                    onClick={() => setHostLimit(n => n + hostPageSize)}>{t('remote.moreHosts')}</button>}
            </div>}
            {history && <CommandHistory blocks={historyHost ? hosts.get(historyHost)?.blocks ?? [] : group.tools}
                targets={targets} history={history} close={() => setHistory(null)} select={setSelected} />}
            {current && currentTarget && <RemoteDetail block={current} target={currentTarget} close={() => setSelected(null)} />}
        </section>
    )
}
