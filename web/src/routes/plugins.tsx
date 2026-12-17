import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Bell, BrainCircuit, CodeXml, ListFilter, MessagesSquare, Mic2, ShieldCheck, SquareTerminal, Table2, Workflow } from 'lucide-react'
import { PluginGroup, PluginPage, PluginRow } from '@/components/PluginLayout'
import { useJevSettings } from '@/hooks/queries/useJevSettings'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useLocalPluginEnabled } from '@/hooks/useLocalPluginEnabled'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

export default function PluginsPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const goBack = useAppGoBack()
    const client = useQueryClient()
    const { machines, isLoading } = useMachines(api, true)
    const machine = machines.find(item => item.active)
    const voice = useLocalPluginEnabled('voice')
    const viewer = useLocalPluginEnabled('code-viewer')
    const terminal = useLocalPluginEnabled('terminal')
    const jev = useJevSettings()

    const memoryKey = ['openviking-plugin'] as const
    const memory = useQuery({ queryKey: memoryKey, queryFn: () => api.getOpenVikingPluginSettings(), retry: false })
    const saveMemory = useMutation({
        mutationFn: (enabled: boolean) => api.setOpenVikingPluginEnabled(enabled),
        onSuccess: data => client.setQueryData(memoryKey, data)
    })
    const barkKey = ['bark-settings'] as const
    const bark = useQuery({ queryKey: barkKey, queryFn: () => api.getBarkSettings(), retry: false })
    const saveBark = useMutation({
        mutationFn: (enabled: boolean) => api.saveBarkSettings(undefined, enabled),
        onSuccess: data => client.setQueryData(barkKey, data)
    })
    const failed = t('plugins.settingsFailed')

    return <PluginPage title={t('features.plugins')} onBack={goBack}>
        <PluginGroup title={t('plugins.tools')}>
            <PluginRow icon={Workflow} title={t('pipelines.title')} onOpen={() => void navigate({ to: '/plugins/pipelines' })} />
            <PluginRow icon={Table2} title={t('dataView.title')} onOpen={() => void navigate({ to: '/plugins/data' })} />
            <PluginRow icon={ShieldCheck} title={t('mfa.title')} onOpen={() => void navigate({ to: '/plugins/mfa' })} />
        </PluginGroup>
        <PluginGroup title={t('plugins.session')}>
            <PluginRow icon={SquareTerminal} title={t('plugins.terminal.title')}
                onOpen={() => void navigate({ to: '/plugins/terminal' })}
                toggle={{ label: t('plugins.terminal.toggle'), checked: terminal.enabled, onChange: terminal.setEnabled }} />
            <PluginRow icon={CodeXml} title={t('plugins.viewer')}
                toggle={{ label: t('plugins.viewer'), checked: viewer.enabled, onChange: viewer.setEnabled }} />
            <PluginRow icon={Mic2} title={t('plugins.voice.title')}
                onOpen={() => void navigate({ to: '/plugins/voice' })}
                toggle={{ label: t('plugins.voice.toggle'), checked: voice.enabled, onChange: voice.setEnabled }} />
            <PluginRow icon={BrainCircuit} title="OpenViking"
                status={memory.isError || saveMemory.isError ? failed : !isLoading && !machine ? t('plugins.offline') : undefined}
                onOpen={() => void navigate({ to: '/plugins/openviking', search: { machineId: machine?.id } })}
                toggle={{
                    label: t('plugins.openViking.toggle'), disabled: !memory.data || saveMemory.isPending,
                    checked: !!(saveMemory.isPending ? saveMemory.variables : memory.data?.enabled), onChange: saveMemory.mutate
                }} />
            <PluginRow icon={ListFilter} title={t('plugins.jev.title')} status={jev.failed ? failed : undefined}
                onOpen={() => void navigate({ to: '/plugins/jev' })}
                toggle={{
                    label: t('plugins.jev.toggle'), checked: !!jev.value?.enabled, disabled: jev.disabled,
                    onChange: enabled => jev.update({ enabled })
                }} />
        </PluginGroup>
        <PluginGroup title={t('plugins.messages')}>
            <PluginRow icon={Bell} title={t('plugins.notifications.title')}
                status={bark.isError || saveBark.isError ? failed : bark.data && !bark.data.configured ? t('plugins.setupBark') : undefined}
                onOpen={() => void navigate({ to: '/plugins/notifications' })}
                toggle={{
                    label: t('plugins.notifications.toggle'), disabled: !bark.data?.configured || saveBark.isPending,
                    checked: saveBark.isPending ? saveBark.variables : !!bark.data?.configured && bark.data.enabled !== false,
                    onChange: saveBark.mutate
                }} />
            <PluginRow icon={MessagesSquare} title={t('plugins.dws')} onOpen={() => void navigate({ to: '/plugins/dws' })} />
        </PluginGroup>
    </PluginPage>
}
