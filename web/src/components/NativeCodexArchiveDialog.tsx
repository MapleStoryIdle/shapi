import { useState } from 'react'
import type { ApiClient } from '@/api/client'
import { publishNativeCodexArchive } from '@/lib/native-codex-realtime-events'
import { useTranslation } from '@/lib/use-translation'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'

export function NativeCodexArchiveDialog(props: {
    api: ApiClient
    machineId: string
    sessionId: string
    title: string
    onClose: () => void
    onArchived?: () => void
}) {
    const { t } = useTranslation()
    const [pending, setPending] = useState(false)
    const { api, machineId, sessionId } = props
    return (
        <ConfirmDialog
            isOpen
            onClose={props.onClose}
            title={t('recentCodex.archive.title')}
            description={t('recentCodex.archive.nativeDescription', { name: props.title })}
            confirmLabel={t('recentCodex.archive.confirm')}
            confirmingLabel={t('recentCodex.archive.confirming')}
            isPending={pending}
            destructive
            onConfirm={async () => {
                setPending(true)
                try {
                    const result = await api.archiveCodexSession(sessionId, { machineId })
                    if (!result.success) throw new Error(result.error)
                    publishNativeCodexArchive(machineId, sessionId)
                    props.onArchived?.()
                } finally {
                    setPending(false)
                }
            }}
        />
    )
}
