import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpenCheck, X } from 'lucide-react'
import { GrowthProjectSchema, type GrowthAction, type GrowthPreview, type GrowthProject, type GrowthView } from '@hapi/protocol/schemas'
import type { ChatBlock } from '@/chat/types'
import type { SessionDetailSource } from '@/components/session-details/types'
import { useOptionalAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { getShareCacheNamespace } from '@/lib/shareCacheScope'
import { invalidatePredictionMemories } from '@/lib/prompt-prediction'
import type { ReplySignal, TaskOutcome } from '@hapi/protocol/schemas'
import { currentTurn, matchGrowth, observeGrowth, quoteMarker, recentQuestion } from './signals'

export function growthOwnerKey(app: ReturnType<typeof useOptionalAppContext>) {
    return app && JSON.stringify([app.baseUrl, getShareCacheNamespace(app.token), app.user?.workspaceId, app.user?.id])
}

export function useGrowth<Preview extends boolean>(activeOnly: Preview, available = true, project?: GrowthProject) {
    const app = useOptionalAppContext()
    const client = useQueryClient()
    const key = ['growth', growthOwnerKey(app)]
    const statsKey = ['growth-draft-stats', key[1]]
    type Stats = { shown: number; accepted: number }
    const stats = client.getQueryData<Stats>(statsKey)
    const count = (field: keyof Stats) => client.setQueryData<Stats>(statsKey, (prev = { shown: 0, accepted: 0 }) =>
        ({ ...prev, [field]: prev[field] + 1 }))
    const query = useQuery({
        queryKey: [...key, activeOnly, project],
        enabled: available && typeof app?.api.getGrowth === 'function',
        queryFn: ({ signal }) => app!.api.getGrowth(activeOnly, signal, project),
        staleTime: activeOnly ? 60_000 : 0, gcTime: 120_000, retry: false
    })
    const action = useMutation({
        mutationFn: (input: GrowthAction) => app!.api.growthAction(input),
        onSuccess: async (result, input) => {
            if (result.ok && app?.user?.workspaceId &&
                ['approve', 'remember', 'edit', 'feedback', 'revoke', 'delete', 'clear', 'enable', 'retrieval'].includes(input.action)) {
                invalidatePredictionMemories(app.user.workspaceId, app.user.id)
            }
            if (input.action === 'clear') client.removeQueries({ queryKey: statsKey })
            if (input.action !== 'enable' && input.action !== 'clear') return
            if (input.action === 'enable' && input.feature === 'auto') return
            if (input.action !== 'enable' || input.feature !== 'search') {
                await client.invalidateQueries({ queryKey: ['evolution'] })
            }
            // Drop previously downloaded notes and pending debounce callbacks immediately.
            client.removeQueries({ queryKey: [...key, true], type: 'inactive' })
            await client.resetQueries({ queryKey: [...key, true], type: 'active' })
        },
        onSettled: (result, error, input) => Promise.all([
            client.invalidateQueries({
                queryKey: (input.action === 'quote' || input.action === 'enable' || input.action === 'clear') && !error ? [...key, false] : key
            }),
            result?.ok && ['retrieval', 'enable', 'clear', 'model', 'reviewModel'].includes(input.action) &&
                client.invalidateQueries({ queryKey: ['memory-runtime', key[1]] })
        ])
    })
    const refreshReport = () => {
        if (!activeOnly && !query.isFetching) void query.refetch()
    }
    return { query, action, stats, count, refreshReport }
}

type Match = { item: GrowthPreview; append: () => boolean }
export type GrowthDraft = { previous?: string; items: GrowthPreview[]; confidence?: GrowthView['draftConfidence']; show: (match?: Match) => void }

// Evaluate the draft on the device only. Don't publish keystrokes to a parent
// component or let a late response overwrite a different draft.
export function useGrowthDraft(growth: GrowthDraft | undefined, text: string, write: (value: string, at: number) => void) {
    const { t } = useTranslation()
    useEffect(() => {
        if (!growth?.items.length || !text.trim()) return
        let live = true
        const timer = setTimeout(() => {
            const item = matchGrowth(growth.items, text, growth.previous, growth.confidence)
            if (item) growth.show({ item, append() {
                if (!live) return false
                const value = text + '\n\n' + quoteMarker + t('growth.reference') + '〕' + item.text
                write(value, value.length)
                return true
            } })
        }, 300)
        return () => {
            live = false
            clearTimeout(timer)
            growth.show()
        }
    }, [growth, text, write, t])
}

export function useProjectGrowth(source: SessionDetailSource, blocks: readonly ChatBlock[], paused: boolean) {
    const { api, machineId, path, kind, sessionId } = source
    const { t } = useTranslation()
    const project = useMemo(() => GrowthProjectSchema.safeParse({ machineId, path }).data, [machineId, path])
    // Session belongs in both the preview request and its cache key, never in an observation's project.
    const preview = useMemo(() => project && { ...project, sessionId }, [project, sessionId])
    const { query, action, count } = useGrowth(true, !!project, preview)
    const client = useQueryClient()
    const viewer = growthOwnerKey(useOptionalAppContext())
    const scope = JSON.stringify([viewer, kind, sessionId, project])
    const searching = !!query.data?.searchEnabled && !query.isError
    const learning = !!query.data?.enabled && !query.isError
    const [match, show] = useState<Match>()
    const [hidden, hide] = useState('')
    const last = useRef('')
    const previous = searching && !paused ? recentQuestion(blocks) : undefined
    const draft = useMemo<GrowthDraft | undefined>(() => !searching || !project || paused ? undefined : {
        items: query.data!.items.filter(i => i.state === 'active'
            && (query.data?.scoped || (i.project?.machineId === project.machineId && i.project.path === project.path))),
        previous, show, confidence: query.data?.draftConfidence
    }, [searching, project, paused, query.data, previous])

    useEffect(() => {
        if (!learning || !project || paused || !blocks.length) return
        const collect = () => {
            if (document.hidden) return
            const now = Date.now()
            const replies: ReplySignal[] = []
            const outcomes: TaskOutcome[] = []
            const observations = observeGrowth(blocks, now, kind === 'managed' ? replies : undefined, outcomes)
            const current = currentTurn(blocks, observations, now)
            if (!observations.length && !replies.length && !outcomes.length) return
            const input = { action: 'observe', source: kind, project, sessionId, observations, current,
                ...(outcomes.length ? { outcomes } : {}),
                ...(replies.length ? { replies } : {}) } as const
            const signature = JSON.stringify([scope, observations.map(o => [o.kind, o.event]), replies, outcomes, current?.event])
            if (signature === last.current) return
            last.current = signature
            void api.growthAction(input).then(result => {
                if (!result.ok) return
                if (result.autoSaved) {
                    void client.invalidateQueries({ queryKey: ['growth', viewer, true, project] })
                    void client.invalidateQueries({ queryKey: ['growth', viewer, false], refetchType: 'none' })
                }
            }).catch(() => { if (last.current === signature) last.current = '' })
        }
        const timer = setTimeout(collect, 800)
        document.addEventListener('visibilitychange', collect)
        return () => {
            clearTimeout(timer)
            document.removeEventListener('visibilitychange', collect)
        }
    }, [api, learning, project, kind, sessionId, blocks, paused, scope, client, viewer])

    const item = match?.item
    const identity = JSON.stringify([sessionId, item?.id, item?.revision])
    const visible = match && item && draft?.items.includes(item) && identity !== hidden && project
    const shown = useRef('')
    useEffect(() => {
        if (!visible || shown.current === identity) return
        shown.current = identity
        count('shown')
    }, [visible, identity, count])
    const hint = visible
        ? <div className="pointer-events-auto mx-auto flex w-[calc(100%-1.5rem)] max-w-content items-center rounded-xl bg-[var(--app-bg)] px-2 text-xs shadow-sm">
            <BookOpenCheck size={16} className="mx-1.5 shrink-0 text-[var(--app-link)]" />
            <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={item.text}>{item.text}</span>
            <button type="button" className="min-h-11 shrink-0 px-2 font-medium text-[var(--app-link)]"
                disabled={action.isPending} onClick={() => {
                    action.mutate({ action: 'quote', id: item.id, revision: item.revision, project, sessionId },
                        { onSuccess: result => {
                            if (result.ok && match.append()) {
                                if (result.ticket) api.rememberQuote(sessionId, result.ticket)
                                count('accepted')
                            }
                            shown.current = ''
                        } })
                }}>{t(action.isError ? 'growth.retry' : 'growth.quote')}</button>
            <button type="button" className="grid size-10 shrink-0 place-items-center text-[var(--app-hint)]"
                aria-label={t('button.close')} onClick={() => hide(identity)}><X size={14} /></button>
        </div> : null
    return { draft, hint, memory: null }
}
