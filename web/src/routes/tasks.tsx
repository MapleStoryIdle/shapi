import { useSearch } from '@tanstack/react-router'
import { useState } from 'react'
import { primary } from '@/components/ui/FormControls'
import { Plus } from 'lucide-react'
import { SessionToolPage } from '@/components/SessionToolPage'
import { TaskDrawer } from '@/components/workbench/TaskDrawer'
import { InboxTasks } from '@/components/workbench/InboxTasks'
import { useWorkbenchSources } from '@/hooks/queries/useWorkbench'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { getWorkbenchScope } from '@/lib/workbench'

export default function TasksPage() {
    const { baseUrl, token } = useAppContext()
    const scope = getWorkbenchScope(baseUrl, token)
    return <Tasks key={scope} scope={scope} />
}

function Tasks({ scope }: { scope: string }) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const { task } = useSearch({ from: '/tasks' })
    const sources = useWorkbenchSources(api)
    const [open, setOpen] = useState<boolean>()

    return (
        <SessionToolPage title={t('workbench.tab.tasks')}>
            <button type="button" className={primary + ' justify-self-end'}
                onClick={() => setOpen(true)}>
                <Plus size={16} aria-hidden />{t('workbench.home.new')}
            </button>
            <InboxTasks key={task} focusTaskId={task} api={api} scope={scope} visible titles={sources.titles} projects={sources.sessionPaths} />
            {open !== undefined && <TaskDrawer api={api} scope={scope} sources={sources} visible={open} onOpenChange={setOpen} />}
        </SessionToolPage>
    )
}
