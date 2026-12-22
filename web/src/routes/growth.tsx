import { useMatch } from '@tanstack/react-router'
import { GrowthSettingsLink } from '@/components/growth/GrowthSettingsLink'
import { GrowthCenter } from '@/components/growth/GrowthCenter'
import { SessionToolPage } from '@/components/SessionToolPage'
import { useAppContext } from '@/lib/app-context'
import { growthOwnerKey } from '@/components/growth/useGrowth'
import { useTranslation } from '@/lib/use-translation'

export default function GrowthPage() {
    const { t } = useTranslation()
    const owner = growthOwnerKey(useAppContext())
    const settings = !!useMatch({ from: '/growth/settings', shouldThrow: false })
    return (
        <SessionToolPage title={t(settings ? 'growth.settings' : 'growth.title')}
            actions={!settings && <GrowthSettingsLink />}>
            <GrowthCenter key={owner} settings={settings} />
        </SessionToolPage>
    )
}
