import { useState } from 'react'
import { useSearch } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { SessionToolPage } from '@/components/SessionToolPage'
import { TaskDrawer } from '@/components/workbench/TaskDrawer'
import { WorkbenchTasks } from '@/components/workbench/WorkbenchTasks'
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
            <button type="button" className="inline-flex min-h-11 items-center gap-2 justify-self-end text-sm font-medium text-[var(--app-link)]"
                onClick={() => setOpen(true)}>
                <Plus size={16} aria-hidden />{t('workbench.home.new')}
            </button>
            <WorkbenchTasks api={api} scope={scope} visible focusTaskId={task} titles={sources.titles} />
            {open !== undefined && <TaskDrawer api={api} scope={scope} sources={sources} visible={open} onOpenChange={setOpen} />}
        </SessionToolPage>
    )
}
