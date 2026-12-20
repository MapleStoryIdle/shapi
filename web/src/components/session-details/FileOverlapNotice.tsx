import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { TriangleAlert, X } from 'lucide-react'
import { supportsSource, useOpenViewer } from '@/components/CodeViewer/Entry'
import { queryKeys } from '@/lib/query-keys'
import type { SessionsResponse } from '@/types/api'
import type { ApiClient } from '@/api/client'
import type { ChatBlock } from '@/chat/types'
import { useTranslation } from '@/lib/use-translation'
import { checkPeers, turnWrites, type Overlap } from './fileOverlap'

type Watch = {
    api: ApiClient; blocks: readonly ChatBlock[]; running: boolean; machineId?: string | null; root?: string | null
    managedId?: string; nativeId?: string; workbenchSource?: boolean
}

export function useFileOverlap({ api, blocks, running, root, machineId, managedId, nativeId, workbenchSource }: Watch) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const [dismissed, dismiss] = useState('')
    const edits = useMemo(() => root ? turnWrites(blocks, root) : null, [blocks, root])
    const files = edits?.files ?? []
    const scope = { root: root ?? '', machineId: machineId ?? '', managedId, nativeId, workbenchSource }
    const enabled = Boolean(running && root && machineId && files.length)
    const peers = useQuery({
        queryKey: ['file-overlap', scope, edits?.turn],
        enabled, gcTime: 0, staleTime: 15_000, retry: false,
        refetchInterval: enabled ? 25_000 : false,
        queryFn: ({ signal }) => checkPeers(api, scope, signal, client.getQueryData<SessionsResponse>(queryKeys.sessions)?.sessions)
    })
    const wanted = new Set(files)
    const hits = [
        ...(edits?.overlaps ?? []).map(path => ({ path, peer: t('inspector.agents') })),
        ...(peers.data ?? []).filter(hit => wanted.has(hit.path))
    ]
    const key = JSON.stringify([scope, edits?.turn, hits])
    return hits.length && dismissed !== key
        ? <FileOverlapNotice key={key} hits={hits} close={() => dismiss(key)} />
        : null
}

function FileOverlapNotice({ hits, close }: { hits: Overlap[]; close: () => void }) {
    const { t } = useTranslation()
    const open = useOpenViewer()
    const [show, toggle] = useState(false)
    return <div role="status" className="pointer-events-auto mx-auto w-[calc(100%-1.5rem)] max-w-content rounded-xl border border-amber-500/30 bg-[var(--app-bg)] text-xs shadow-sm">
        <div className="flex items-center">
            <button type="button" aria-expanded={show} onClick={() => toggle(!show)}
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3">
                <TriangleAlert className="size-4 shrink-0 text-amber-500" />
                <span className="shrink-0 font-medium">{t('message.fileOverlap')}</span>
                <span className="truncate">{hits[0].path.split('/').pop()}</span>
                {hits.length > 1 && <span>+{hits.length - 1}</span>}
            </button>
            <button type="button" className="grid size-10 shrink-0 place-items-center" aria-label={t('button.close')} onClick={close}><X size={15} /></button>
        </div>
        {show && <div className="max-h-28 overflow-y-auto px-3 pb-2">
            {hits.map(({ peer, path }, i) => <div className="py-1 [overflow-wrap:anywhere]" key={i}>
                <span className="text-[var(--app-hint)]">{peer} · </span>
                {open && supportsSource(path) ? <button type="button" className="min-h-9 text-left text-[var(--app-link)]"
                    onClick={() => open(path)}>{path}</button> : path}
            </div>)}
        </div>}
    </div>
}
