import { useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { FileDiff, Users } from 'lucide-react'
import type { WorkConflict } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { SessionSummary } from '@/types/api'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'
import { encodeBase64 } from '@/lib/utils'
import { getSessionDisplayTitle } from '@/lib/session-title'
import { randomId } from '@/lib/randomId'
import { SessionJump, WorkError, hintClass } from './WorkbenchUI'

export function conflictId(item: WorkConflict): string {
    return JSON.stringify([item.machineId, item.path, item.sessionIds, item.at])
}

export function relativeConflictPath(root: string | undefined, path: string) {
    if (!root) return null
    const prefix = root.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
    const file = path.replaceAll('\\', '/')
    const windows = /^[a-z]:\//i.test(prefix)
    if (!(windows ? file.toLowerCase().startsWith(prefix.toLowerCase()) : file.startsWith(prefix))) return null
    const relative = file.slice(prefix.length)
    return relative && !relative.split('/').some(part => !part || part === '..' || part === '.') ? relative : null
}

// A slow or unavailable recipient must not block all other active editors.
export async function notifyEditors(ids: readonly string[], send: (id: string) => Promise<void>) {
    const remaining = ids.values()
    const failures: unknown[] = []
    async function worker() {
        for (const id of remaining) {
            try { await send(id) } catch (error) { failures.push(error) }
        }
    }
    await Promise.all(Array.from({ length: Math.min(3, ids.length) }, worker))
    if (failures.length) throw failures[0]
}

export function WorkConflictPanel({ api, item, sessions, close, ignore, preferred }: {
    api: ApiClient; item: WorkConflict; sessions: SessionSummary[]; close: () => void; ignore: () => void; preferred?: string
}) {
    const { t, locale } = useTranslation()
    const members = item.sessionIds.map(id => sessions.find(row => row.id === id && row.metadata?.machineId === item.machineId))
        .filter((row): row is SessionSummary => row !== undefined)
    const [owner, setOwner] = useState(preferred ?? '')
    const [sent, setSent] = useState<string[]>([])
    const [error, setError] = useState<unknown>()
    const [busy, setBusy] = useState(false)
    const inFlight = useRef(false)
    const receipts = useRef(new Map<string, string>())
    const ready = members.length === item.sessionIds.length && members.some(row => row.id === owner)
    const notify = item.sessionIds.filter(id => id !== owner && !sent.includes(id))

    async function coordinate() {
        if (!ready || inFlight.current || !notify.length) return
        inFlight.current = true
        setBusy(true)
        setError(null)
        try {
            await notifyEditors(notify, async id => {
                const key = JSON.stringify([owner, id])
                const requestId = receipts.current.get(key) ?? randomId()
                receipts.current.set(key, requestId)
                await api.coordinateWork({ machineId: item.machineId, path: item.path, ownerId: owner, notifyId: id, requestId, locale })
                setSent(previous => [...previous, id])
            })
        } catch (err) {
            setError(err)
        } finally {
            setBusy(false)
            inFlight.current = false
        }
    }

    return (
        <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={t('workbench.overlap.title')} busy={busy}
            desktopDialog desktopClassName="max-w-lg">
            <div className="grid gap-4">
                <code className="rounded-xl bg-[var(--app-subtle-bg)] p-3 text-sm [overflow-wrap:anywhere]">{item.path}</code>
                <fieldset disabled={busy || sent.length > 0} className="grid min-w-0 gap-2">
                    <legend className="mb-2 text-sm font-semibold">{t('workbench.overlap.owner')}</legend>
                    {members.map(row => {
                        const path = relativeConflictPath(row.metadata?.path, item.path)
                        return (
                            <div key={row.id} className="flex min-w-0 flex-wrap items-center gap-x-3 rounded-xl border border-[var(--app-border)] px-3 text-sm">
                                <label className="flex min-h-12 min-w-0 flex-1 basis-40 items-center gap-2">
                                    <input type="radio" name="owner" className="accent-[var(--app-link)]" checked={owner === row.id}
                                        onChange={() => setOwner(row.id)} />
                                    <span className="min-w-0 truncate">{getSessionDisplayTitle(row)}</span>
                                </label>
                                <div className="flex min-h-11 items-center gap-3">
                                    <SessionJump id={row.id}>{t('workbench.session')}</SessionJump>
                                    {path ? <Link to="/sessions/$sessionId/file" params={{ sessionId: row.id }}
                                        search={{ path: encodeBase64(path), staged: false, from: 'session' }}
                                        className="inline-flex items-center gap-1 text-[var(--app-link)]">
                                        <FileDiff size={15} aria-hidden="true" />{t('workbench.overlap.diff')}
                                    </Link> : null}
                                </div>
                            </div>
                        )
                    })}
                </fieldset>
                {members.length < item.sessionIds.length ? <p className={hintClass}>{t('workbench.sessionUnavailable')}</p> : null}
                {error ? <WorkError operation="coordinate" error={error} /> : null}
                <p role="status" className={hintClass}>{t(!notify.length ? 'workbench.overlap.sent' : 'workbench.overlap.note')}</p>
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" className="h-11 rounded-xl" disabled={busy} onClick={ignore}>
                        {t(notify.length ? 'workbench.overlap.ignore' : 'button.close')}
                    </Button>
                    {notify.length ? (
                        <Button className="h-11 gap-1.5 rounded-xl" disabled={busy || !ready} onClick={() => void coordinate()}>
                            <Users size={16} aria-hidden="true" />{t('workbench.overlap.notify', { n: notify.length })}
                        </Button>
                    ) : null}
                </div>
            </div>
        </BottomDrawer>
    )
}
