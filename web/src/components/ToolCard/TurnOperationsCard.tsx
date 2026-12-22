import { useMemo, useState } from 'react'
import { Check, ChevronRight, CircleDashed, Globe, LoaderCircle, Monitor, Server, X } from 'lucide-react'
import type { OperationKind, UiKind } from '@hapi/protocol/operation'
import type { SessionDetailTimeline } from '@/chat/sessionDetailTimeline'
import { isOperationGroup, type OperationToolGroup } from '@/chat/toolGroups'
import type { ToolCallBlock } from '@/chat/types'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { RemoteRunnerContext, splitHost } from './RemoteHostAddresses'
import { RemoteOperationsCard, RemoteTurnHistory, remoteState } from './RemoteOperationsCard'
import { OperationHistory } from './OperationHistory'
import { formatTerminalExecutionDuration, terminalStateLabel } from './terminalExecution'
import { uiInfo, uiState } from './uiActivity'

const kinds = ['remote', 'browser', 'computer'] as const
const icons = { remote: Server, browser: Globe, computer: Monitor }
const colors = { remote: 'remote-operation-active', browser: 'text-[var(--app-link)]', computer: 'text-[var(--operation-computer)]' }

function uiTime(block: ToolCallBlock) {
    return new Date(block.tool.startedAt ?? block.createdAt).toTimeString().slice(0, 8)
}

function uiDuration({ tool }: ToolCallBlock) {
    return formatTerminalExecutionDuration(tool.durationMs ??
        (tool.completedAt == null ? null : tool.completedAt - (tool.startedAt ?? tool.createdAt)))
}

function DeviceHistory({ blocks, kind, close }: { blocks: ToolCallBlock[]; kind: UiKind; close: () => void }) {
    const { t } = useTranslation()
    const [selected, select] = useState<string | null>(null)
    const current = selected ? blocks.find(block => block.id === selected) : null
    const targets = useMemo(() => [...new Set(blocks.map(b => uiInfo(b, kind).target).filter(Boolean))], [blocks, kind])
    const title = (block: ToolCallBlock) => t('operation.action.' + uiInfo(block, kind).action)
    return <>
        <OperationHistory blocks={blocks} kind={kind} initialFilter="all" state={uiState}
            close={close} title={t('operation.history.' + kind)}
            subtitle={() => targets.length ? <span className="line-clamp-2 break-all">{targets.slice(0, 3).join(' · ')}{targets.length > 3 && ' …'}</span> : undefined}>
            {visible => visible.map(block => {
                const state = uiState(block)
                const Icon = state === 'failed' ? X : state === 'completed' ? Check : state === 'running' ? LoaderCircle : CircleDashed
                const color = state === 'failed' ? 'text-[var(--app-badge-error-text)]' : state === 'completed'
                    ? 'text-[var(--app-badge-success-text)]' : colors[kind]
                const target = uiInfo(block, kind).target
                return <button type="button" key={block.id} aria-haspopup="dialog" onClick={() => select(block.id)}
                    className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[var(--app-subtle-bg)]">
                    <span className="text-[11px] tabular-nums text-[var(--app-hint)]">{uiTime(block)}</span>
                    <Icon size={15} aria-label={terminalStateLabel(state, t)} className={color + (state === 'running' ? ' motion-safe:animate-spin' : '')} />
                    <span className="min-w-0 flex-1 truncate">{title(block)}{target && targets.length > 1 && ' · ' + target}</span>
                    <span className="text-xs text-[var(--app-hint)]">{state === 'completed' ? uiDuration(block) : terminalStateLabel(state, t)}</span>
                    <ChevronRight size={14} className="text-[var(--app-hint)]" />
                </button>
            })}
        </OperationHistory>
        {current && <ChatDetailDialog open onOpenChange={open => { if (!open) select(null) }} title={title(current)}
            testId="operation-detail" subtitle={uiInfo(current, kind).target}>
            <div className="flex items-center justify-between gap-2 text-sm text-[var(--app-hint)]">
                <span>{t('operation.' + kind)} · {uiTime(current)}</span>
                <span>{[terminalStateLabel(uiState(current), t), uiDuration(current)].filter(Boolean).join(' · ')}</span>
            </div>
        </ChatDetailDialog>}
    </>
}

function TurnHistory({ group, kind, close }: { group: OperationToolGroup; kind: OperationKind; close: () => void }) {
    const { operations } = group
    return kind === 'remote'
        ? <RemoteTurnHistory blocks={operations.remote} targets={operations.targets} close={close} />
        : <DeviceHistory kind={kind} blocks={operations[kind]} close={close} />
}

// Only look within the live turn. Prefer in-flight calls to already finished
// siblings; a click/keystroke may follow a successful selection in another call.
function dockTarget({ operations }: OperationToolGroup, kind: OperationKind) {
    const blocks = operations[kind]
    const start = Math.max(0, blocks.length - 64)
    let current = -1
    let active = false
    let latest = -Infinity
    for (let i = start; i < blocks.length; i++) {
        const block = blocks[i]!
        const running = block.tool.state === 'running' || block.tool.state === 'pending'
        const time = block.tool.startedAt ?? block.createdAt
        if (active && !running) continue
        if (active === running && time < latest) continue
        current = i
        active = running
        latest = time
    }
    if (current < 0) return undefined
    if (kind === 'remote') {
        const block = blocks[current]!
        const host = operations.targets.get(block.id)?.host
        return host && (active || remoteState(block) === 'completed') ? splitHost(host).name : undefined
    }
    for (let i = current; i >= start; i--) {
        const block = blocks[i]!
        if ((block.tool.startedAt ?? block.createdAt) > latest) continue
        const info = uiInfo(block, kind)
        if (!info.changesTarget) continue
        return (i === current && active) || uiState(block) === 'completed' ? info.target : undefined
    }
    return undefined
}

// Keep the drawer owned by the session, independent of transient status changes.
export function useTurnOperations(timeline: SessionDetailTimeline, sessionId: string, api: ApiClient, machineId?: string | null) {
    const [opened, setOpened] = useState<{ sessionId: string; id: string; kind: OperationKind } | null>(null)
    const tail = timeline.visible.at(-1)
    const live = tail && isOperationGroup(tail) ? tail : null
    const targets = useMemo(() => live ? {
        browser: dockTarget(live, 'browser'),
        computer: dockTarget(live, 'computer'),
        remote: dockTarget(live, 'remote')
    } : undefined, [live])
    const group = useMemo(() => {
        if (opened?.sessionId !== sessionId) return null
        const match = timeline.grouped.findLast(item => item.id === opened.id)
        return match && isOperationGroup(match) ? match : null
    }, [opened, sessionId, timeline.grouped])
    return {
        targets,
        opener: (kind: OperationKind) => live?.operations[kind].length
            ? () => setOpened({ sessionId, id: live.id, kind }) : undefined,
        drawer: group && opened ? (
            <RemoteRunnerContext.Provider value={{ api, machineId }}>
                <TurnHistory key={group.id + opened.kind} group={group} kind={opened.kind} close={() => setOpened(null)} />
            </RemoteRunnerContext.Provider>
        ) : null
    }
}

function OperationRow({ group, kind, open }: { group: OperationToolGroup; kind: OperationKind; open: () => void }) {
    const { t } = useTranslation()
    const blocks = group.operations[kind]
    const { count, running, failed } = useMemo(() => {
        const targets = new Set<string>()
        let running = false, failed = 0
        for (const block of blocks) {
            const target = kind === 'remote' ? group.operations.targets.get(block.id)?.host :
                kind === 'browser' ? uiInfo(block, kind).page : uiInfo(block, kind).target
            if (target) targets.add(target)
            const state = kind === 'remote' ? remoteState(block) : uiState(block)
            if (state === 'running' || state === 'pending') running = true
            if (state === 'failed') failed++
        }
        return { count: targets.size, running, failed }
    }, [blocks, group.operations, kind])
    const Icon = icons[kind]
    return <button type="button" aria-haspopup="dialog" data-operation-row={kind} onClick={open}
        className="flex min-h-12 w-full items-center gap-2 border-b border-[var(--app-divider)] text-[13px] last:border-none">
        <Icon size={17} className={colors[kind] + ' shrink-0'} />
        <span className="shrink-0 font-medium">{kind === 'remote' ? t('remote.title') : t('operation.' + kind)}</span>
        <span className="min-w-0 flex-1 truncate text-left text-xs text-[var(--app-hint)]">
            {count > 0 && t(kind === 'remote' ? 'remote.hosts' : 'operation.targets.' + kind, { n: count })}
        </span>
        {failed > 0 && <span className="text-xs text-amber-600 dark:text-amber-400">{t('remote.failed', { n: failed })}</span>}
        {running && <LoaderCircle size={13} aria-label={t('remote.running')} className={colors[kind] + ' motion-safe:animate-spin'} />}
        <span className={'text-xs ' + (running ? colors[kind] : 'text-[var(--app-hint)]')}>
            {t(kind === 'remote' ? 'remote.commands' : 'operation.count', { n: blocks.length })}
        </span>
        <ChevronRight size={15} className="shrink-0 text-[var(--app-hint)]" />
    </button>
}

export function TurnOperationsCard({ group }: { group: OperationToolGroup }) {
    const { t } = useTranslation()
    const [selected, select] = useState<OperationKind | null>(null)
    const { operations } = group
    if (operations.remote.length === group.tools.length) {
        return <RemoteOperationsCard group={group} targets={operations.targets} />
    }
    return <section data-turn-operations className="w-full min-w-0 max-w-[32rem] rounded-2xl border border-[var(--app-divider)] bg-[var(--app-bg)] px-3 text-[var(--app-fg)]">
        {group.needsOlderHistory && <div className="pt-2 text-xs text-[var(--app-hint)]">{t('remote.partial')}</div>}
        {kinds.map(kind => operations[kind].length > 0 &&
            <OperationRow key={kind} group={group} kind={kind} open={() => select(kind)} />)}
        {selected && <TurnHistory key={selected} group={group} kind={selected} close={() => select(null)} />}
    </section>
}
