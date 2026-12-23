import { useToolView } from '@/hooks/useToolView'
import { useAppContext } from '@/lib/app-context'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useMonitors } from '@/hooks/queries/useMonitors'
import { AutomationTabs } from '@/components/AutomationTabs'
import EventRuleCenter from '@/components/EventRuleCenter'

export default function EventRulesPage() {
    const { api } = useAppContext()
    const view = useToolView()
    const back = useAppGoBack()
    const { monitors } = useMonitors(api, { poll: false })
    return <EventRuleCenter view={view} back={back} tabs={<AutomationTabs active="rules" monitors={monitors} />} />
}
