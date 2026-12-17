import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpenCheck, X } from 'lucide-react'
import { GrowthProjectSchema, type GrowthAction, type GrowthItem } from '@hapi/protocol/schemas'
import type { ChatBlock } from '@/chat/types'
import type { SessionDetailSource } from '@/components/session-details/types'
import { useOptionalAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { getShareCacheNamespace } from '@/lib/shareCacheScope'
import { matchGrowth, observeGrowth, quoteMarker } from './signals'

export function growthOwnerKey(app: ReturnType<typeof useOptionalAppContext>) {
    return app && JSON.stringify([app.baseUrl, getShareCacheNamespace(app.token), app.user?.workspaceId, app.user?.id])
}

export function useGrowth(activeOnly: boolean, available = true) {
    const app = useOptionalAppContext()
    const client = useQueryClient()
    const key = ['growth', growthOwnerKey(app)]
    const query = useQuery({
        queryKey: [...key, activeOnly],
        enabled: available && typeof app?.api.getGrowth === 'function',
        queryFn: ({ signal }) => app!.api.getGrowth(activeOnly, signal),
        staleTime: activeOnly ? 60_000 : 0, gcTime: 120_000, retry: false
    })
    const action = useMutation({
        mutationFn: (input: GrowthAction) => app!.api.growthAction(input),
        onSettled: (_result, _error, input) => client.invalidateQueries({
            queryKey: input.action === 'quote' && !_error ? [...key, false] : key
        })
    })
    return { query, action }
}

type Match = { item: GrowthItem; append: () => void }
export type GrowthDraft = { items: GrowthItem[]; show: (match?: Match) => void }

// Evaluate the draft on the device only. Don't publish keystrokes to a parent
// component or let a late response overwrite a different draft.
export function useGrowthDraft(growth: GrowthDraft | undefined, text: string, write: (value: string, at: number) => void) {
    const { t } = useTranslation()
    useEffect(() => {
        if (!growth?.items.length || !text.trim()) return
        let live = true
        const timer = setTimeout(() => {
            const item = matchGrowth(growth.items, text)
            if (item) growth.show({ item, append() {
                if (!live) return
                const value = text + '\n\n' + quoteMarker + t('growth.reference') + '〕' + item.text
                write(value, value.length)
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
    const { query, action } = useGrowth(true, !!project)
    const enabled = !!query.data?.enabled && !query.isError
    const [match, show] = useState<Match>()
    const [hidden, hide] = useState('')
    const last = useRef('')
    const draft = useMemo<GrowthDraft | undefined>(() => !enabled || !project || paused ? undefined : {
        items: query.data!.items.filter(i => i.state === 'active'
            && i.project.machineId === project.machineId && i.project.path === project.path),
        show
    }, [enabled, project, paused, query.data])

    useEffect(() => {
        if (!enabled || !project || paused || !blocks.length) return
        const timer = setTimeout(() => {
            const observations = observeGrowth(blocks)
            if (!observations.length) return
            const input = { action: 'observe', source: kind, project, sessionId, observations } as const
            const signature = JSON.stringify([project, kind, sessionId, observations.map(o => [o.kind, o.event])])
            if (signature === last.current) return
            last.current = signature
            void api.growthAction(input).catch(() => { if (last.current === signature) last.current = '' })
        }, 800)
        return () => clearTimeout(timer)
    }, [api, enabled, project, kind, sessionId, blocks, paused])

    const item = match?.item
    const identity = JSON.stringify([sessionId, item?.id, item?.revision])
    const hint = match && item && draft?.items.includes(item) && identity !== hidden && project
        ? <div className="pointer-events-auto mx-auto flex w-[calc(100%-1.5rem)] max-w-content items-center rounded-xl bg-[var(--app-bg)] px-2 text-xs shadow-sm">
            <BookOpenCheck size={16} className="mx-1.5 shrink-0 text-[var(--app-link)]" />
            <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={item.text}>{item.text}</span>
            <button type="button" className="min-h-11 shrink-0 px-2 font-medium text-[var(--app-link)]"
                disabled={action.isPending} onClick={() => {
                    action.mutate({ action: 'quote', id: item.id, revision: item.revision, project },
                        { onSuccess: () => match.append() })
                }}>{t(action.isError ? 'growth.retry' : 'growth.quote')}</button>
            <button type="button" className="grid size-10 shrink-0 place-items-center text-[var(--app-hint)]"
                aria-label={t('button.close')} onClick={() => hide(identity)}><X size={14} /></button>
        </div> : null
    return { draft, hint }
}
