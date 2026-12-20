import { PluginPage } from '@/components/PluginLayout'
import { BarkSettings } from '@/components/settings/BarkSettings'
import { useTranslation } from '@/lib/use-translation'

export default function NotificationsPluginPage() {
    const { t } = useTranslation()
    return <PluginPage title={t('plugins.notifications.title')}>
        <BarkSettings />
    </PluginPage>
}
