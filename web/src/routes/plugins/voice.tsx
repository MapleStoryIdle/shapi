import { useAppGoBack } from '@/hooks/useAppGoBack'
import { SettingsPageContent } from '@/routes/settings'

export default function VoicePluginPage() {
    const goBack = useAppGoBack()
    return <SettingsPageContent mode="voice" onBack={goBack} />
}
