import { Mic } from 'lucide-react'
import { PluginRow, pluginPanel } from '@/components/PluginLayout'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useLocalPluginEnabled } from '@/hooks/useLocalPluginEnabled'
import { useTranslation } from '@/lib/use-translation'
import { SettingsPageContent } from '@/routes/settings'

export default function VoicePluginPage() {
    const goBack = useAppGoBack()
    const { t } = useTranslation()
    const voice = useLocalPluginEnabled('voice')
    return <SettingsPageContent mode="voice" onBack={goBack} pluginControl={
        <section className={pluginPanel}>
            <PluginRow icon={Mic} title={t('plugins.voice.toggle')}
                toggle={{ label: t('plugins.voice.toggle'), checked: voice.enabled, onChange: voice.setEnabled }} />
        </section>
    } />
}
