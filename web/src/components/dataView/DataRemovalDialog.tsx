import type { DataCard } from '@hapi/protocol/schemas'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useTranslation } from '@/lib/use-translation'
import { useWords } from './common'

export function expiresOnUnpin(card: DataCard) {
    return card.favorite && Date.now() - card.createdAt >= 86_400_000
}

export function DataRemovalDialog({ card, unpin, close, confirm }: {
    card: DataCard
    unpin: boolean
    close: () => void
    confirm: () => Promise<void>
}) {
    const { t } = useTranslation()
    const w = useWords()
    return <ConfirmDialog isOpen destructive isPending={false}
        title={unpin ? w('取消收藏会删除已过期数据，继续？', 'Unpin and remove expired data?')
            : w('从工作区删除此快照？', 'Delete this workspace snapshot?')}
        description={card.title}
        confirmLabel={unpin ? w('取消收藏并删除', 'Unpin and delete') : w('删除', 'Delete')}
        confirmingLabel={t('loading')} onClose={close} onConfirm={confirm} />
}
