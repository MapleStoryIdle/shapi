import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { SESSION_CLEANUP_BATCH_SIZE, type SessionCleanupPreview } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { queryKeys } from '@/lib/query-keys'
import { removeSessionsFromCache } from '@/lib/session-removal-cache'
import { useTranslation } from '@/lib/use-translation'

export function SessionHistoryCleanup({ api }: { api: ApiClient }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    return <>
        <button type="button" onClick={() => setOpen(true)} className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--app-subtle-bg)]">
            {t('cleanup.title')}
            <ChevronRight className="h-4 w-4 text-[var(--app-hint)]" aria-hidden />
        </button>
        {open && <CleanupDrawer api={api} close={() => setOpen(false)} />}
    </>
}

const PREVIEW_PAGE_SIZE = 40

function CleanupDrawer({ api, close }: { api: ApiClient; close: () => void }) {
    const { t, locale } = useTranslation()
    const queryClient = useQueryClient()
    const [days, setDays] = useState<7 | 30>(30)
    const [preview, setPreview] = useState<SessionCleanupPreview | null>(null)
    const [confirming, setConfirming] = useState(false)
    const [previewExpanded, setPreviewExpanded] = useState(false)
    const [previewLimit, setPreviewLimit] = useState(PREVIEW_PAGE_SIZE)
    const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale), [locale])
    const [progress, setProgress] = useState<number | null>(null)
    const [result, setResult] = useState<string | null>(null)
    const [failed, setFailed] = useState(false)
    const request = useRef<AbortController | null>(null)
    const busy = progress !== null

    useEffect(() => {
        const controller = new AbortController()
        setPreview(null)
        setPreviewExpanded(false)
        setPreviewLimit(PREVIEW_PAGE_SIZE)
        setFailed(false)
        setConfirming(false)
        const timeout = setTimeout(() => controller.abort(), 15_000)
        let current = true
        api.previewSessionCleanup(days, controller.signal).then(data => {
            if (current && data.days === days) setPreview(data)
        }).catch(() => {
            if (current) setFailed(true)
        }).finally(() => clearTimeout(timeout))
        return () => {
            current = false
            clearTimeout(timeout)
            controller.abort()
            request.current?.abort()
        }
    }, [api, days])

    async function remove() {
        if (!confirming || !preview || preview.days !== days || request.current) return
        const controller = new AbortController()
        request.current = controller
        setProgress(0)
        let deleted = 0
        try {
            for (let offset = 0; offset < preview.targets.length; offset += SESSION_CLEANUP_BATCH_SIZE) {
                if (controller.signal.aborted) return
                const targets = preview.targets.slice(offset, offset + SESSION_CLEANUP_BATCH_SIZE)
                    .map(({ id, revision }) => ({ id, revision }))
                const timer = setTimeout(() => controller.abort(), 30_000)
                try {
                    const batch = await api.cleanupSessions({ days, targets }, controller.signal)
                    deleted += batch.deleted.length
                    removeSessionsFromCache(queryClient, batch.deleted)
                    setProgress(offset + targets.length)
                } finally {
                    clearTimeout(timer)
                }
            }
            setResult(t('cleanup.done', { deleted, skipped: preview.targets.length - deleted }))
        } catch {
            setResult(t('cleanup.interrupted', { deleted }))
        } finally {
            request.current = null
            setProgress(null)
            void queryClient.invalidateQueries({ queryKey: queryKeys.sessions })
        }
    }

    const count = preview?.targets.length ?? 0
    return <BottomDrawer open onOpenChange={next => { if (!next && !busy) close() }}
        title={t('cleanup.title')} busy={busy} desktopDialog density="compact">
        <div className="space-y-4 px-4 pb-4 text-sm">
            {result ? <>
                <p role="status">{result}</p>
                <Button className="min-h-11 w-full" onClick={close}>{t('button.close')}</Button>
            </> : <>
                <div className="flex gap-1 rounded-xl bg-[var(--app-secondary-bg)] p-1">
                    {([7, 30] as const).map(value => <button key={value} type="button" disabled={busy}
                        aria-pressed={days === value} onClick={() => setDays(value)}
                        className="min-h-10 flex-1 rounded-lg font-medium text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm">
                        {t('cleanup.older', { days: value })}
                    </button>)}
                </div>
                {failed ? <p role="alert" className="text-[var(--app-danger)]">{t('cleanup.failed')}</p>
                    : !preview ? <p role="status">{t('cleanup.loading')}</p>
                    : <>
                        {count ? <details onToggle={event => setPreviewExpanded(event.currentTarget.open)}>
                            <summary className="cursor-pointer py-1 font-medium">{t('cleanup.count', { count })}</summary>
                            {previewExpanded ? (
                                <div className="mt-2 max-h-48 overflow-y-auto overscroll-contain">
                                    <ul className="divide-y divide-[var(--app-divider)]">
                                        {preview.targets.slice(0, previewLimit).map(row => <li key={row.id} className="flex items-center gap-2 py-2">
                                            <span className="min-w-0 flex-1 truncate" title={row.title}>{row.title}</span>
                                            <time className="shrink-0 text-xs tabular-nums text-[var(--app-hint)]">{dateFormat.format(row.updatedAt)}</time>
                                        </li>)}
                                    </ul>
                                    {previewLimit < count ? (
                                        <button type="button" className="min-h-11 w-full text-left text-[var(--app-link)]"
                                            onClick={() => setPreviewLimit(value => value + PREVIEW_PAGE_SIZE)}>
                                            {t('cleanup.showMore')}
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                        </details> : <p role="status">{t('cleanup.empty')}</p>}
                        <p className="text-[var(--app-hint)]">{t('cleanup.scope', { count: preview.protectedCount })}</p>
                        {count > 0 && (confirming ? <>
                            <p role="alert" className="font-medium">{t('cleanup.warning', { count })}</p>
                            <div className="flex gap-2">
                                <Button disabled={busy} className="min-h-11 flex-1" variant="secondary" onClick={() => setConfirming(false)}>{t('button.cancel')}</Button>
                                <Button disabled={busy} className="min-h-11 flex-1" variant="destructive" onClick={() => void remove()}>
                                    {busy ? t('cleanup.progress', { current: progress ?? 0, count }) : t('cleanup.confirm')}
                                </Button>
                            </div>
                        </> : <Button className="min-h-11 w-full" variant="destructive" onClick={() => setConfirming(true)}>{t('cleanup.action', { count })}</Button>)}
                    </>}
            </>}
        </div>
    </BottomDrawer>
}
