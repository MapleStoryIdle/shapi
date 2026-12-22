import { ChevronRight, FolderGit2, GitBranch } from 'lucide-react'
import type { ApiClient } from '@/api/client'
import { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useTranslation } from '@/lib/use-translation'

type GitDirectory = ReturnType<typeof useMachineGitBranch>
type GitRepository = GitDirectory['childRepositories'][number]

export function getGitRepositories(cwd: string | null, git: GitDirectory): GitRepository[] {
    if (!cwd || (git.repositoryState !== 'git' && git.repositoryState !== 'non-git')) return []
    const children = git.childRepositories ?? []
    if (!git.isGitRepository) return children
    const name = cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd
    return [{ name, cwd }, ...children.filter(child => child.cwd !== cwd)]
}

function RepositoryRow(props: {
    api: ApiClient | null
    machineId: string | null
    repository: { name: string; cwd: string }
    git?: ReturnType<typeof useMachineGitBranch>
    onOpen: (cwd: string) => void
}) {
    const { t } = useTranslation()
    const { repository } = props
    const childGit = useMachineGitBranch(props.api, props.machineId, repository.cwd, !props.git, { refetchInterval: false })
    const git = props.git ?? childGit
    const branch = git.branch === 'detached' ? t('gitBranches.detached') : git.branch ?? 'Git'
    return <button type="button" onClick={() => props.onOpen(repository.cwd)} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-[var(--app-subtle-bg)] focus-visible:ring-2 focus-visible:ring-[var(--app-link)]">
        <FolderGit2 className="h-4 w-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
            <span className="block truncate text-sm" title={repository.cwd}>{repository.name}</span>
            <span className="mt-1 flex min-h-4 min-w-0 items-center gap-1.5 text-xs text-[var(--app-hint)]">
                {git.repositoryState === 'git' ? <>
                    <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate" title={branch}>{branch}</span>
                    {git.isDirty ? <span className="shrink-0 text-amber-500" aria-label={t('recentCodex.gitDirty')} title={t('recentCodex.gitDirty')}>*</span> : null}
                </> : git.repositoryState !== 'loading' ? <span>{t(git.repositoryState === 'non-git' ? 'recentCodex.nonGit' : 'recentCodex.gitUnavailable')}</span> : null}
            </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
    </button>
}

export function GitRepositoriesDrawer(props: {
    api: ApiClient | null
    machineId: string | null
    cwd: string | null
    git: GitDirectory
    repositories: GitRepository[]
    open: boolean
    onOpenChange: (open: boolean) => void
    onSelect: (cwd: string) => void
}) {
    const { t } = useTranslation()
    const incomplete = props.git.childRepositoriesTruncated || props.git.childRepositoriesError
    return (
        <BottomDrawer open={props.open} onOpenChange={props.onOpenChange} title={t('recentCodex.gitRepositories')}
            density="compact" desktopDialog bodyClassName="space-y-1 p-3">
            {incomplete ? <p className="px-3 text-xs text-[var(--app-hint)]">{t('recentCodex.gitPartial')}</p> : null}
            {props.open ? props.repositories.map(repository => (
                <RepositoryRow key={repository.cwd} api={props.api} machineId={props.machineId} repository={repository}
                    git={repository.cwd === props.cwd ? props.git : undefined} onOpen={props.onSelect} />
            )) : null}
        </BottomDrawer>
    )
}
