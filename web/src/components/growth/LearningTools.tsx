import { useNavigate } from '@tanstack/react-router'
import { usePredictionPreferences } from '@/lib/prompt-prediction'
import { PredictionUsage } from '@/components/settings/PredictionSettingsRows'
import { SectionPanel } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import AutomationCenter from '@/components/AutomationCenter'
import { CapabilityObservations } from './CapabilityObservations'
import { ScenarioMemoryPanel } from './ScenarioMemoryPanel'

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

export default function LearningTools({ owner, diagnostics }: { owner: boolean; diagnostics: boolean }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    return <>
        {owner && diagnostics && <CapabilityObservations />}
        {owner && <ScenarioMemoryPanel />}
        <SectionPanel title={t('growth.scheduled')}>
            <AutomationCenter growthOnly back={() => void navigate({ to: '/automations' })}
                openTask={task => void navigate({ to: '/tasks', search: { task } })} />
        </SectionPanel>
    </>
}
