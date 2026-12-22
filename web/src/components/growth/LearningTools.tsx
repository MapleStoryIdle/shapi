import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { usePredictionPreferences } from '@/lib/prompt-prediction'
import { PredictionSettingsRows, PredictionUsage } from '@/components/settings/PredictionSettingsRows'
import { SectionPanel } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import AutomationCenter from '@/components/AutomationCenter'
import { CapabilityTrials } from './CapabilityTrials'

const row = 'flex min-h-12 items-center justify-between gap-2 px-4 py-2 text-sm hover:bg-[var(--app-subtle-bg)]'

export function GrowthUsage() {
    const { t } = useTranslation()
    const { key, settings } = usePredictionPreferences()
    const learning = settings.enabled && settings.learn
    if (!key) return null
    return <SectionPanel title={t('prediction.title')}>
        <div className="py-1 text-sm">
            <PredictionUsage scope={key} learning={learning} nightly={!!(learning && settings.nightly)} />
        </div>
    </SectionPanel>
}

export default function LearningTools({ trials }: { trials: boolean }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    return <>
        {trials && <CapabilityTrials />}
        <SectionPanel title={t('growth.habits')}>
            <div className="divide-y divide-[var(--app-divider)] text-sm">
                <PredictionSettingsRows visible={{ prediction: true, optimize: true, library: true }} />
                <Link to="/plugins/openviking" className={row}>{t('growth.external')}<ChevronRight size={16} /></Link>
            </div>
        </SectionPanel>
        <SectionPanel title={t('growth.scheduled')}>
            <AutomationCenter growthOnly back={() => void navigate({ to: '/automations' })}
                openTask={task => void navigate({ to: '/tasks', search: { task } })} />
        </SectionPanel>
    </>
}
