import { useState } from 'react'
import type { ApiClient } from '@/api/client'
import { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { useWorkbenchSources } from '@/hooks/queries/useWorkbench'
import { useAppContext } from '@/lib/app-context'
import { getWorkbenchScope } from '@/lib/workbench'
import { TeamEditor } from './TeamEditor'
import { WorkbenchTasks } from './WorkbenchTasks'

type DrawerState = {
    visible: boolean
    onOpenChange: (open: boolean) => void
    initialSourceId?: string
}

export function SessionTaskDrawer(props: DrawerState) {
    const { api, baseUrl, token } = useAppContext()
    const scope = getWorkbenchScope(baseUrl, token)
    const sources = useWorkbenchSources(api, props.visible)
    return <TaskDrawer key={scope} {...props} api={api} scope={scope} sources={sources} />
}

export function TaskDrawer({ api, scope, sources, ...drawer }: DrawerState & {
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
