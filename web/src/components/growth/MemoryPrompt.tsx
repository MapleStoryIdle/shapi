import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { GrowthAction, GrowthSaveResult, MemoryNotice } from '@hapi/protocol/schemas'
import { useSessionConnection } from '@/lib/session-connection-context'
import { useTranslation } from '@/lib/use-translation'

type Conflict = Extract<GrowthSaveResult, { ok: false }>['review']
type Scope = 'project' | 'global' | 'session' | 'directory'

export function MemoryPrompt({ note, close, save }: {
    note: MemoryNotice
    close: () => void
    save: (input: GrowthAction) => Promise<GrowthSaveResult>
}) {
    const { t } = useTranslation()
    const connection = useSessionConnection()
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    const [existing, setExisting] = useState<{ scope: Scope; review: Conflict }>()
    // The connection recovery control takes priority in the same header corner.
    if (connection && connection.health !== 'connected') return null

    const target = { id: note.id, revision: note.revision }
    const submit = async (scope: Scope | 'ignore', review?: Conflict) => {
        if (busy) return
        setBusy(true)
        setFailed(false)
        try {
            const result = await save(scope === 'ignore' ? { action: 'ignore', ...target } : {
                action: 'approve', ...target, scope, text: note.text, lifetime: 'rolling',
                ...(review && { decision: { mode: 'replace', id: review.id, revision: review.revision } })
            })
            if (result.ok) close()
            else if (scope !== 'ignore') setExisting({ scope, review: result.review })
        } catch {
            setFailed(true)
        } finally { setBusy(false) }
    }
    const button = 'min-h-11 rounded-xl px-2.5 text-sm font-medium hover:bg-[var(--app-secondary-bg)] disabled:opacity-50'
    const primary = button + ' font-semibold text-[var(--app-link)]'
    return <Dialog.Root modal={false} onOpenChange={open => {
        if (open) {
            setExisting(undefined)
            setFailed(false)
        }
    }}>
        <Dialog.Trigger aria-label={t('growth.prompt.open')} disabled={busy}
            className="pointer-events-auto flex size-11 touch-manipulation justify-center border-0 bg-transparent pt-1.5 text-amber-500 hover:text-amber-600 focus-visible:outline-2 focus-visible:outline-[var(--app-link)] dark:text-amber-400">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                <path fillRule="evenodd" d="M8 17.5c0-3-4-4.2-4-9a7 7 0 0 1 13.8-1.7A7 7 0 0 1 18 8.5c0 4.8-4 6-4 9H8Zm.2-8.9a.8.8 0 0 0 0 1.2l2 2v4.1h1.6v-4.1l2-2a.8.8 0 0 0-1.2-1.2L11 10.3 9.4 8.6a.8.8 0 0 0-1.2 0Z" />
                <path d="M20 1.5 21 4l2.5 1L21 6l-1 2.5L19 6l-2.5-1L19 4Z" />
                <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M8.8 19.5h4.4M10.1 22h1.8" />
            </svg>
        </Dialog.Trigger>
        <Dialog.Content aria-busy={busy} onOpenAutoFocus={event => {
            event.preventDefault()
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
        }} className="pointer-events-auto absolute right-0 top-full z-10 rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] text-left text-[var(--app-fg)] shadow-[0_8px_32px_rgba(0,0,0,0.14)] outline-none"
            style={{ width: 'min(19rem, calc(100vw - var(--app-safe-area-left) - var(--app-safe-area-right) - 1.5rem))' }}>
            <span aria-hidden="true" className="absolute -top-[7px] right-[15px] size-3 rotate-45 border-l border-t border-[var(--app-border)] bg-[var(--app-bg)]" />
            <div className="flex flex-col overflow-y-auto overscroll-contain"
                style={{ maxHeight: 'min(16rem, calc(var(--app-viewport-height, 100dvh) - var(--app-safe-area-top) - var(--app-safe-area-bottom) - 7.5rem))' }}>
                <div className="flex shrink-0 items-center justify-between pl-4">
                    <Dialog.Title className="text-sm font-semibold">{t('growth.prompt.title')}</Dialog.Title>
                    <Dialog.Close aria-label={t('button.close')} className="grid size-11 place-items-center text-[var(--app-hint)]">
                        <X size={16} />
                    </Dialog.Close>
                </div>
                <div className="min-h-12 space-y-2 overflow-y-auto overscroll-contain whitespace-pre-wrap px-4 pb-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
                    <Dialog.Description>{note.text}</Dialog.Description>
                    {existing && <p className="rounded-lg bg-[var(--app-secondary-bg)] p-2">
                        {t('growth.prompt.previous')} · {existing.review.text}
                    </p>}
                    {failed ? <p role="alert">{t('growth.failed')}</p> : (existing || note.conflict) &&
                        <p className="text-xs text-[var(--app-hint)]">{t('growth.prompt.conflict')}</p>}
                </div>
                <div className="mx-1.5 flex shrink-0 flex-wrap items-center justify-between border-t border-[var(--app-divider)]">
                    {existing ? <>
                        <button type="button" className={button} disabled={busy}
                            onClick={() => setExisting(undefined)}>{t('growth.cancel')}</button>
                        <button type="button" className={primary} disabled={busy}
                            onClick={() => void submit(existing.scope, existing.review)}>{t('growth.replace')}</button>
                    </> : <>
                        <button type="button" className={button + ' text-[var(--app-hint)]'} disabled={busy}
                            onClick={() => void submit('ignore')}>{t('growth.ignore')}</button>
                        <button type="button" className={button + ' ml-auto'} disabled={busy}
                            onClick={() => void submit('session')}>{t('growth.prompt.session')}</button>
                        <button type="button" className={button} disabled={busy}
                            onClick={() => void submit('directory')}>{t('growth.prompt.directory')}</button>
                        <button type="button" className={button} disabled={busy}
                            onClick={() => void submit('global')}>{t('growth.prompt.global')}</button>
                        <button type="button" className={primary} disabled={busy}
                            onClick={() => void submit('project')}>{t('growth.prompt.project')}</button>
                    </>}
                </div>
            </div>
        </Dialog.Content>
    </Dialog.Root>
}
