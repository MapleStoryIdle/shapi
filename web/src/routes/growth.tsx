import { GrowthCenter } from '@/components/growth/GrowthCenter'
import { SessionToolPage } from '@/components/SessionToolPage'
import { useAppContext } from '@/lib/app-context'
import { growthOwnerKey } from '@/components/growth/useGrowth'
import { useTranslation } from '@/lib/use-translation'

export default function GrowthPage() {
    const { t } = useTranslation()
    const owner = growthOwnerKey(useAppContext())
    return (
        <SessionToolPage title={t('growth.title')}>
            <GrowthCenter key={owner} />
        </SessionToolPage>
    )
}
