import type { ApiClient } from '@/api/client'
import { useWorkTasks } from '@/hooks/queries/useWorkbench'
import { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { TeamRuns } from './TeamRuns'

export function WorkbenchTasks(props: {
    api: ApiClient
    scope: string
    visible: boolean
    focusTaskId?: string
    inDrawer?: boolean
    titles: ReadonlyMap<string, string>
}) {
    const { api, scope, visible } = props
    const query = useWorkTasks(api, scope, visible)
    const { action } = useWorkbenchTasks(api, scope)

    return (
        <TeamRuns tasks={query.data?.tasks ?? []} loading={query.isPending} error={query.error} refreshing={query.isFetching} onRefresh={() => void query.refetch()}
            action={action} titles={props.titles} visible={visible} focusTaskId={props.focusTaskId} inDrawer={props.inDrawer} />
    )
}
