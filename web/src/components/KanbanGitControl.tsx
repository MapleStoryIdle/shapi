import { lazy, Suspense, useState, type ReactNode } from 'react'
import { FolderGit2, ChevronRight, FileText } from 'lucide-react'
import type { ApiClient } from '@/api/client'
import { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import { getGitRepositories, GitRepositoriesDrawer } from './GitRepositoriesDrawer'
import { useTranslation } from '@/lib/use-translation'

const GitBranchesDrawer = lazy(() => import('./GitBranchesDrawer').then(module => ({ default: module.GitBranchesDrawer })))

export function KanbanGitControl(props: {
    api: ApiClient
    machineId: string | null
    cwd: string | null
    git: ReturnType<typeof useMachineGitBranch>
    children: ReactNode
}) {
    const { t } = useTranslation()
    const [repositoriesOpen, setRepositoriesOpen] = useState(false)
    const [selectedCwd, setSelectedCwd] = useState<string | null>(null)
    const [gitOpen, setGitOpen] = useState(false)
    const { git } = props
    const repositories = getGitRepositories(props.cwd, git)
    const hasRepositories = repositories.length > (git.isGitRepository ? 1 : 0)
    const incomplete = git.childRepositoriesTruncated || git.childRepositoriesError
    const failed = git.repositoryState === 'error' || (git.repositoryState === 'non-git' && incomplete && !hasRepositories)
    const available = Boolean(props.machineId && props.cwd && (git.isGitRepository || hasRepositories))
    const repositoryNames = repositories.slice(0, 2).map(repository => repository.name).join(' · ')
    const openGit = (cwd: string) => { setSelectedCwd(cwd); setGitOpen(true) }
    if (git.repositoryState === 'loading') return null
    const content = hasRepositories ? <>
        <FolderGit2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" data-git-repository-icon />
        <span className="min-w-0 truncate" title={repositories.map(repository => repository.name).join(' · ')}>{repositoryNames}</span>
        {incomplete ? <span className="shrink-0">…</span> : null}
        <ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </> : git.isGitRepository ? props.children : <>
        <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" data-non-git-text-icon />
        <span>{t(failed ? 'recentCodex.gitUnavailable' : 'recentCodex.nonGit')}</span>
    </>
    return <>
        <button type="button" disabled={!available}
            className="pointer-events-auto relative -my-1.5 flex min-h-8 min-w-0 max-w-full items-center gap-2 rounded-md py-1.5 text-left text-xs leading-4 text-[var(--app-hint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] enabled:hover:text-[var(--app-link)]"
            aria-label={hasRepositories ? t('recentCodex.gitRepositoriesCount', { count: repositories.length }) : undefined}
            data-kanban-git-control
            onClick={event => {
                event.stopPropagation()
                if (hasRepositories) setRepositoriesOpen(true)
                else if (available && props.cwd) openGit(props.cwd)
            }}>
            {content}
        </button>
        <GitRepositoriesDrawer api={props.api} machineId={props.machineId} cwd={props.cwd} git={git}
            repositories={repositories} open={repositoriesOpen} onOpenChange={setRepositoriesOpen} onSelect={openGit} />
        {selectedCwd ? <Suspense fallback={null}><GitBranchesDrawer api={props.api} machineId={props.machineId} cwd={selectedCwd} open={gitOpen} onOpenChange={setGitOpen} /></Suspense> : null}
    </>
}
