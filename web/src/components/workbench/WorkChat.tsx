import { useState } from 'react'
import type { WorkConflict } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { Session, SessionSummary } from '@/types/api'
import { SessionDetailStatusNotice } from '@/components/SessionDetailStatusNotice'
import { useWorkConflicts } from '@/hooks/queries/useWorkbench'
import { getSessionDisplayTitle } from '@/lib/session-title'
import { useTranslation } from '@/lib/use-translation'
import { WorkbenchDraft } from './WorkbenchDraft'
import { WorkConflictPanel, conflictId } from './WorkConflictPanel'

export function WorkChat({ api, session, sessions, busy, open, setOpen, replyId, scope }: {
    api: ApiClient; session: Session; sessions: SessionSummary[]; busy: boolean
    open: boolean; setOpen: (visible: boolean) => void
    scope: string
    replyId?: string
}) {
    const { t } = useTranslation()
    const [ignored, setIgnored] = useState<string[]>([])
    const [selected, setSelected] = useState<WorkConflict>()
    const conflicts = useWorkConflicts(api, scope, session.active)
    const item = conflicts.data?.conflicts.find(row => row.sessionIds.includes(session.id) && !ignored.includes(conflictId(row)))
    return (
        <>
            {item ? (
                <SessionDetailStatusNotice tone="warning" compact title={t('workbench.overlap.warning', {
                    file: item.path.split(/[\\/]/).at(-1)?.slice(-32) ?? ''
                })} action={{ label: t('workbench.overlap.resolve'), onClick: () => setSelected(item) }}
                    secondaryAction={{ label: t('workbench.overlap.ignore'), onClick: () => setIgnored(ids => [...ids, conflictId(item)]) }} />
            ) : null}
            {selected ? <WorkConflictPanel api={api} item={selected} preferred={session.id} sessions={sessions}
                close={() => setSelected(undefined)} ignore={() => {
                    setIgnored(ids => [...ids, conflictId(selected)])
                    setSelected(undefined)
                }} /> : null}
            <WorkbenchDraft key={replyId ?? session.id} api={api} scope={scope} active={open} onOpenChange={setOpen} replyId={replyId} source={{
                id: session.id, title: getSessionDisplayTitle(session), path: session.metadata?.path ?? '', model: session.model, busy
            }} />
        </>
    )
}
