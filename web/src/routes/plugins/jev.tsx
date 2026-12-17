import { ListFilter } from 'lucide-react'
import { PluginGroup, PluginPage, PluginRow } from '@/components/PluginLayout'
import { useJevSettings } from '@/hooks/queries/useJevSettings'
import { useTranslation } from '@/lib/use-translation'

export default function JevPluginPage() {
    const { t } = useTranslation()
    const { value, disabled, update, failed, retry } = useJevSettings()
    return <PluginPage title={t('plugins.jev.title')}>
        <PluginGroup title={t('plugins.jev.description')}>
            <PluginRow icon={ListFilter} title={t('plugins.jev.title')} toggle={{
                label: t('plugins.jev.toggle'), checked: !!value?.enabled, disabled,
                onChange: enabled => update({ enabled })
            }} />
        </PluginGroup>
        <PluginGroup title={t('plugins.jev.preset')}>
            {(['shadow', 'conservative', 'balanced'] as const).map(preset =>
                <label key={preset} className="flex min-h-14 cursor-pointer items-center gap-3 border-t border-[var(--app-divider)] px-4 py-2 text-sm first:border-0">
                    <input type="radio" name="preset" className="size-4 shrink-0 accent-[var(--app-link)]" disabled={disabled}
                        checked={value?.preset === preset} onChange={() => update({ preset })} />
                    {t('plugins.jev.' + preset)}
                </label>)}
        </PluginGroup>
        {failed && <p role="alert" className="px-3 text-sm">{t('plugins.settingsFailed')}
            {!value && <button type="button" className="ml-3 min-h-11 text-[var(--app-link)]" onClick={() => void retry()}>{t('pipelines.retry')}</button>}
        </p>}
        <p className="px-3 text-xs leading-5 text-[var(--app-hint)]">{t('plugins.jev.note')}</p>
    </PluginPage>
}
