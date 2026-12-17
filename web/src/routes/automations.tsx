import { useAppContext } from '@/lib/app-context'
import { useMonitors } from '@/hooks/queries/useMonitors'
import { AutomationTabs } from '@/components/AutomationTabs'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useNavigate } from '@tanstack/react-router'
import AutomationCenter from '@/components/AutomationCenter'

export default function AutomationsPage() {
    const navigate = useNavigate()
    const goBack = useAppGoBack()
    const { api } = useAppContext()
    const { monitors } = useMonitors(api)
    return <AutomationCenter back={goBack} tabs={<AutomationTabs active="schedules" monitors={monitors} />}
        openTask={task => void navigate({ to: '/tasks', search: { task } })} />
}
