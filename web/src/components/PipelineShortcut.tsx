import { useState } from 'react'
import type { ApiClient } from '@/api/client'
import type { SessionSummary } from '@/types/api'
import { getSessionDisplayTitle } from '@/lib/session-title'
import { pipelineHistory, pipelineOrder, pipelineProject, usePipelineHistoryKey } from '@/lib/pipeline-history'
import { useTranslation } from '@/lib/use-translation'
import { ChatDetailDialog } from './ui/ChatDetailDialog'
import { SessionPipelineOverview } from './SessionPipelineOverview'

type Project = { id: string; path: string; name: string; sessions: SessionSummary[] }

function groupProjects(sessions: SessionSummary[]) {
    const projects = new Map<string, Project>()
    const names = new Map<string, number>()
    const paths = new Map<string, number>()
    for (const session of sessions) {
        const id = pipelineProject(session.metadata)
        const path = session.metadata?.path
        if (!id || !path) continue
        const existing = projects.get(id)
        if (existing) {
            existing.sessions.push(session)
            continue
        }
        const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
        names.set(name, (names.get(name) ?? 0) + 1)
        paths.set(path, (paths.get(path) ?? 0) + 1)
        projects.set(id, { id, path, name, sessions: [session] })
    }
    return [...projects.values()].map(item => ({
        ...item,
        label: (names.get(item.name) === 1 ? item.name : item.path)
            + (paths.get(item.path) === 1 ? '' : ' · ' + item.sessions[0].metadata?.machineId?.slice(0, 8))
    }))
}

const pickerClass = 'h-11 min-w-0 flex-1 truncate rounded-xl bg-[var(--app-subtle-bg)] px-3 text-sm'

export function PipelineShortcut({ api, sessions, current, close, goToChat }: {
    api: ApiClient
    sessions: SessionSummary[]
    current: string | null
    close: () => void
    goToChat: (id: string) => void
}) {
    const { t } = useTranslation()
    const key = usePipelineHistoryKey()
    const [history] = useState(() => pipelineHistory(key))
    const rank = pipelineOrder(history, 'project')
    const projects = groupProjects(sessions).sort((a, b) => rank(b.id) - rank(a.id))
    const [selected, setSelected] = useState<string | null>(current)
    const first = projects[0]
    const project = projects.find(item => item.sessions.some(session => session.id === selected))
        ?? (first && (projects.length === 1 || rank(first.id)) ? first : undefined)
    function preferred(item: Project) {
        const recent = history.find(entry => entry.project === item.id)?.session
        return item.sessions.find(chat => chat.id === current)
            ?? item.sessions.find(chat => chat.id === recent)
            ?? item.sessions.reduce((a, b) => b.updatedAt > a.updatedAt ? b : a)
    }
    const session = project?.sessions.find(item => item.id === selected) ?? (project && preferred(project))
    const picker = <div className="flex gap-2">
        <select aria-label={t('pipelines.project')} className={pickerClass}
            value={project?.id ?? ''} onChange={event => {
                const item = projects.find(candidate => candidate.id === event.target.value)
                if (item) setSelected(preferred(item).id)
            }}>
            <option value="" disabled>{t('pipelines.chooseProject')}</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        {project && project.sessions.length > 1 && <select aria-label={t('pipelines.session')} className={pickerClass}
            value={session?.id} onChange={event => setSelected(event.target.value)}>
            {project.sessions.map(chat => <option key={chat.id} value={chat.id}>{getSessionDisplayTitle(chat)}</option>)}
        </select>}
    </div>
    if (!session) return <ChatDetailDialog open onOpenChange={open => { if (!open) close() }} title={t('pipelines.title')}>
        {projects.length ? picker : <p className="text-sm text-[var(--app-hint)]">{t('pipelines.noSession')}</p>}
    </ChatDetailDialog>
    return <SessionPipelineOverview key={session.id} api={api} sessionId={session.id} close={close}
        project={session.metadata} sessionPicker={picker} onShown={() => goToChat(session.id)} />
}
