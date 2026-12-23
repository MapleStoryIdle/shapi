import { useState } from 'react'
import type { ApiClient } from '@/api/client'
import { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import type { useWorkbenchSources } from '@/hooks/queries/useWorkbench'
import { TeamEditor } from './TeamEditor'
import { WorkbenchTasks } from './WorkbenchTasks'

export function TaskDrawer({ api, scope, sources, ...drawer }: {
    visible: boolean
    onOpenChange: (open: boolean) => void
    api: ApiClient
    scope: string
    sources: ReturnType<typeof useWorkbenchSources>
}) {
    const { taskOptions, sessionsLoading, sessionsError, titles } = sources
    const { plan, create } = useWorkbenchTasks(api, scope)
    const [focusTaskId, setFocusTaskId] = useState<string>()
    const [previousVisible, setPreviousVisible] = useState(drawer.visible)
    if (drawer.visible !== previousVisible) {
        setPreviousVisible(drawer.visible)
        // Keep the result through the closing animation. Reopen on the form.
        if (drawer.visible) setFocusTaskId(undefined)
    }

    return (
        <TeamEditor {...drawer} api={api} options={taskOptions} sessionsLoading={sessionsLoading} sessionsError={sessionsError}
            plan={plan} create={create} onLaunch={setFocusTaskId}
            result={focusTaskId ? <WorkbenchTasks api={api} scope={scope} titles={titles}
                visible={drawer.visible} focusTaskId={focusTaskId} inDrawer /> : undefined} />
    )
}
