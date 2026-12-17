import { PluginPage } from '@/components/PluginLayout'
import { PipelineSettings } from '@/components/PipelineSettings'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

export default function PipelinePluginPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    return <PluginPage title={t('pipelines.title')}>
        <PipelineSettings api={api} />
    </PluginPage>
}
