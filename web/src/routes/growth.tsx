import { useLayoutEffect, useRef } from 'react'
import { useMatch } from '@tanstack/react-router'
import { GrowthSettingsLink } from '@/components/growth/GrowthSettingsLink'
import { LearningCenter } from '@/components/growth/LearningCenter'
import { SessionToolPage } from '@/components/SessionToolPage'
import { useAppContext } from '@/lib/app-context'
import { growthOwnerKey } from '@/components/growth/useGrowth'
import { useTranslation } from '@/lib/use-translation'

export default function GrowthPage() {
    const { t } = useTranslation()
    const owner = growthOwnerKey(useAppContext())
    const settings = !!useMatch({ from: '/growth/settings', shouldThrow: false })
    const detail = useMatch({ from: '/growth/learning/$ability', shouldThrow: false })
    const viewport = useRef<HTMLDivElement>(null)
    const homeScroll = useRef(0)
    const page = settings ? 'settings' : detail?.params.ability
    useLayoutEffect(() => {
        const el = viewport.current
        if (!el) return
        el.scrollTop = page ? 0 : homeScroll.current
        return () => { if (!page) homeScroll.current = el.scrollTop }
    }, [page])
    return (
        <SessionToolPage scrollRef={viewport} expanded={!detail && !settings} title={t(settings ? 'growth.settings' : 'growth.title')}
            actions={!settings && <GrowthSettingsLink />}>
            <LearningCenter key={owner} ability={detail?.params.ability} settings={settings} />
        </SessionToolPage>
    )
}
