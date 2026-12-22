import type { GrowthAction, GrowthView } from '@hapi/protocol/schemas'
import { PluginSwitch } from '@/components/PluginSwitch'
import { hintClass, panelClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'

export function MemorySwitches({ data, busy, owner, save }: {
    data: Pick<GrowthView, 'searchEnabled' | 'retrieval' | 'enabled'>
    busy: boolean
    owner: boolean
    save: (action: GrowthAction) => void
}) {
    const { t } = useTranslation()
    const switches = [
        ['search', t('growth.searchEnabled'), data.searchEnabled],
        ['auto', t('growth.auto'), !!data.retrieval?.auto],
        ['nightly', t('growth.nightly'), data.enabled]
    ] as const
    return <section id="growth-nightly" className={panelClass + ' divide-y divide-[var(--app-divider)]'}>
        {switches.map(([feature, label, checked]) => <div key={feature} className="px-4">
            <div className="flex min-h-12 items-center justify-between gap-2 text-sm">
                <span className="font-medium">{label}</span>
                <PluginSwitch label={label} checked={checked} disabled={busy || (!owner && feature !== 'search')}
                    onChange={enabled => save({ action: 'enable', feature, enabled })} />
            </div>
            {feature === 'auto' && checked && <p className={hintClass + ' pb-3'}>{t('growth.autoPrivacy')}</p>}
        </div>)}
    </section>
}
