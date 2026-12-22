import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import type { GrowthAction, GrowthProject, GrowthView } from '@hapi/protocol/schemas'
import { PluginGroup } from '@/components/PluginLayout'
import { PluginSwitch } from '@/components/PluginSwitch'
import { PredictionSettingsRows } from '@/components/settings/PredictionSettingsRows'
import { useTranslation } from '@/lib/use-translation'
import { RetrievalSettings } from './RetrievalSettings'

function SettingSwitch({ label, checked, disabled, onChange, hint }: {
    label: string
    checked: boolean
    disabled: boolean
    onChange: (value: boolean) => void
    hint?: string
}) {
    return <div className="px-4">
        <div className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm">
            <span className="font-medium">{label}</span>
            <PluginSwitch label={label} checked={checked} disabled={disabled} onChange={onChange} />
        </div>
        {hint && <p className="pb-3 text-xs leading-relaxed text-[var(--app-hint)]">{hint}</p>}
    </div>
}

const rows = 'divide-y divide-[var(--app-divider)] text-sm'

export default function GrowthSettings({ data, busy, project, save }: {
    data: GrowthView
    busy: boolean
    project?: GrowthProject
    save: (action: GrowthAction) => void
}) {
    const { t } = useTranslation()
    const owner = !!data.mcpEligible
    const auto = !!data.retrieval?.auto
    return <>
        <PluginGroup title={t('growth.settings.memory')}>
            <div className={rows}>
                <SettingSwitch label={t('growth.searchEnabled')} checked={data.searchEnabled} disabled={busy}
                    onChange={enabled => save({ action: 'enable', feature: 'search', enabled })} />
                <SettingSwitch label={t('growth.auto')} checked={auto} disabled={busy || !owner}
                    hint={auto ? t('growth.autoPrivacy') : undefined}
                    onChange={enabled => save({ action: 'enable', feature: 'auto', enabled })} />
                {owner && data.retrieval && <RetrievalSettings settings={data.retrieval} searchable={data.searchEnabled}
                    busy={busy} save={save} project={project} />}
                <Link to="/plugins/openviking" className="flex min-h-12 items-center justify-between gap-2 px-4 py-2 hover:bg-[var(--app-subtle-bg)]">
                    {t('growth.external')}<ChevronRight aria-hidden size={16} className="text-[var(--app-hint)]" />
                </Link>
            </div>
        </PluginGroup>
        <PluginGroup title={t('growth.settings.learning')}>
            <div className={rows}>
                <SettingSwitch label={t('growth.nightly')} checked={data.enabled} disabled={busy || !owner}
                    onChange={enabled => save({ action: 'enable', feature: 'nightly', enabled })} />
                {owner && data.enabled && <SettingSwitch label={t('growth.model')} checked={!!data.modelEnabled}
                    disabled={busy} hint={t('growth.modelPrivacy')} onChange={enabled => save({ action: 'model', enabled })} />}
            </div>
        </PluginGroup>
        <PluginGroup title={t('growth.habits')}>
            <div className={rows}>
                <PredictionSettingsRows visible={{ prediction: true, optimize: true, library: true }} />
            </div>
        </PluginGroup>
    </>
}
