import { PluginPage, pluginPanel } from '@/components/PluginLayout'
import { BriefSettingsForm } from '@/components/workbench/BriefSettings'
import { useTranslation } from '@/lib/use-translation'

export default function DwsPluginPage() {
    const { t } = useTranslation()
    return <PluginPage title={t('plugins.dws')}>
        <section className={pluginPanel + ' px-4 py-2'}>
            <BriefSettingsForm plugin />
        </section>
    </PluginPage>
}
