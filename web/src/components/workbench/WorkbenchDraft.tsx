import { useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, LoaderCircle, Sparkles } from 'lucide-react'
import type { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useWorkbenchDraft } from '@/hooks/mutations/useWorkbenchDraft'
import { useTranslation } from '@/lib/use-translation'
import { queryKeys } from '@/lib/query-keys'
import { randomId } from '@/lib/randomId'
import { useHandoffRange, useHandoffTarget } from './HandoffOptions'
import { WorkError, SessionJump, fieldClass, hintClass } from './WorkbenchUI'

type Source = { id: string; title: string; path: string; model?: string | null; busy: boolean }

export function WorkbenchDraft({ api, source, scope, active = true, onOpenChange, replyId, branchText }: {
    api: ApiClient; source: Source; scope: string; active?: boolean; onOpenChange?: (open: boolean) => void
    replyId?: string
    branchText?: string
}) {
    const { t, locale } = useTranslation()
    const navigate = useNavigate()
    const client = useQueryClient()
    const options = { api, scope, sourceId: source.id, active: active && !branchText }
    const { range, key, valid, loading, selector } = useHandoffRange({ ...options, replyId, busy: source.busy })
    const target = useHandoffTarget(options)
    const draftKey = JSON.stringify([source.id, branchText ? 'branch' : key])
    const { draft, edit, generate, busy: pending } = useWorkbenchDraft(api, draftKey, branchText)
    const [manual, setManual] = useState<string>()
    const preview = draft.generated || !!draft.text || manual === draftKey || !!branchText
    const [instruction, setInstruction] = useState('')
    const [sending, setSending] = useState(false)
    const [destination, setDestination] = useState<string>()
    const [error, setError] = useState<unknown>()
    const request = useRef<{ fingerprint: string; requestId: string } | null>(null)
    const submitting = useRef(false)
    const links = useQuery({
        queryKey: ['workbench', scope, 'links', source.id],
        queryFn: ({ signal }) => api.workHandoffLinks(source.id, signal),
        enabled: active
    })
    const next = instruction.trim()
    const text = draft.text.trim()
    const canStart = target.valid && (!draft.generated || valid) && !source.busy && !pending && !sending && text && text.length <= 16_000 && !destination
    const visible = useRef(active)
    useLayoutEffect(() => {
        visible.current = active
        return () => { visible.current = false }
    }, [active])

    async function start() {
        if (!canStart || submitting.current) return
        const fingerprint = JSON.stringify([draftKey, target.destination, text, next])
        if (request.current?.fingerprint !== fingerprint) request.current = { requestId: randomId(), fingerprint }
        submitting.current = true
        setSending(true)
        setError(undefined)
        try {
            const result = await api.createWorkHandoff({
                sourceSessionId: source.id, requestId: request.current.requestId, text, destination: target.destination,
                ...(next ? { nextInstruction: next } : {})
            })
            setDestination(result.sessionId)
            void client.invalidateQueries({ queryKey: queryKeys.sessions })
            void client.invalidateQueries({ queryKey: ['workbench', scope, 'links'] })
            if (visible.current) void navigate({ to: '/sessions/$sessionId', params: { sessionId: result.sessionId }, search: { fromSessionId: source.id } })
        } catch (err) {
            setError(err)
        } finally {
            submitting.current = false
            setSending(false)
        }
    }

    const content = (
        <div className="grid min-w-0 gap-4">
            <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{source.title}</div>
                <div className="truncate text-xs text-[var(--app-hint)]">{[source.path, source.model].filter(Boolean).join(' · ')}</div>
            </div>
            {links.isError ? <WorkError operation="links" onRetry={() => void links.refetch()} retrying={links.isFetching} /> : null}
            {links.data?.links.length ? (
                <div className="flex flex-wrap gap-3 text-sm">
                    {links.data.links.map(link => {
                        const previous = link.destination === source.id
                        const id = previous ? link.source : link.destination
                        return <SessionJump key={link.source + ':' + link.destination} id={id}>{t(previous ? 'workbench.pass.previous' : 'workbench.pass.following')} · {id.slice(0, 6)}</SessionJump>
                    })}
                </div>
            ) : null}
            {source.busy ? <p role="status" className={hintClass}>{t('workbench.handoff.busy')}</p> : null}
            {!branchText && <fieldset className="grid min-w-0 gap-4" disabled={pending || sending || !!destination}>
                <div className="grid min-w-0 gap-2">
                    <h3 className="text-sm font-medium">{t('handoff.range')}</h3>
                    {selector}
                </div>
                <div className="grid min-w-0 gap-2">
                    <h3 className="text-sm font-medium">{t('handoff.target')}</h3>
                    {target.selector}
                </div>
            </fieldset>}
            {!!draft.error && <WorkError operation="summary" error={draft.error} sessionId={draft.errorSessionId} />}
            {preview && <label className="grid gap-2 text-sm font-medium">
                {t(branchText ? 'inspector.branchText' : 'workbench.draft.handoffText')}
                <textarea className={fieldClass + ' font-normal'} rows={7} maxLength={Math.max(16_000, draft.text.length)}
                    value={draft.text} onChange={event => { setManual(draftKey); edit(event.currentTarget.value) }}
                    disabled={pending || sending || !!destination} />
            </label>}
            {text.length > 16_000 && <p role="alert" className={hintClass}>{t('workbench.handoff.tooLong')}</p>}
            <label className="grid gap-2 text-sm font-medium">
                {t('workbench.pass.instruction')}
                <textarea rows={2} className={fieldClass + ' font-normal'} placeholder={t('workbench.pass.placeholder')}
                    maxLength={4000} value={instruction} onChange={event => setInstruction(event.currentTarget.value)}
                    disabled={sending || !!destination} />
            </label>
            {error ? <WorkError operation="handoff" error={error} /> : null}
            {destination ? <SessionJump id={destination}>{t('workbench.handoff.open')}</SessionJump> : preview ? <>
                <p className="text-xs text-[var(--app-hint)]">{t('workbench.pass.sendCost')}</p>
                <Button type="button" className="h-11 gap-2 rounded-xl" disabled={!canStart} onClick={() => void start()}>
                    {sending ? <LoaderCircle size={18} aria-hidden="true" className="animate-spin" /> : <ArrowRight size={18} aria-hidden="true" />}
                    {t(sending ? 'workbench.handoff.sending' : branchText ? 'inspector.branchStart'
                        : next ? 'workbench.pass.continue' : 'workbench.pass.ready')}
                </Button>
                {!branchText && !draft.generated && !text && !sending &&
                    <Button type="button" variant="outline" onClick={() => setManual(undefined)}>{t('session.back')}</Button>}
            </> : <div className="grid gap-2">
                <Button type="button" disabled={pending || source.busy || !valid} className="h-11 gap-2 rounded-xl"
                    onClick={() => void generate({ kind: 'handoff', sourceSessionId: source.id, locale, range })}>
                    {pending ? <LoaderCircle size={17} aria-hidden="true" className="animate-spin" /> : <Sparkles size={17} aria-hidden="true" />}
                    {t(pending ? 'workbench.draft.generating' : 'workbench.pass.preview')}
                </Button>
                <p className="text-center text-xs text-[var(--app-hint)]">{t('workbench.draft.cost')}</p>
                <Button variant="outline" type="button" disabled={pending || loading} onClick={() => setManual(draftKey)}>
                    {t('workbench.pass.manual')}
                </Button>
            </div>}
        </div>
    )
    // Keep the paid summary and edits when the sheet closes in this chat.
    return onOpenChange ? (
        <BottomDrawer open={active} onOpenChange={onOpenChange} title={t(branchText ? 'inspector.branch' : 'session.action.handoff')}
            inputDialog desktopClassName="max-w-lg" busy={sending}>
            {content}
        </BottomDrawer>
    ) : content
}
