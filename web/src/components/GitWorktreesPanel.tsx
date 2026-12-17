import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { FolderGit2, GitBranchPlus, LoaderCircle, Plus, RefreshCw, Trash2, TreePine } from 'lucide-react'
import type { GitWorktree, GitWorktreeRequest } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { WorktreeCleanup, removalBlock, safeToBatch } from '@/components/WorktreeCleanup'
import { queryKeys } from '@/lib/query-keys'
import { useToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'

const iconButton = 'flex size-10 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-40'
const actionButton = 'flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-full px-3 text-sm font-medium text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-40'

function canAttach(tree: GitWorktree) {
    return !tree.prunable && !tree.primary && !tree.current && !tree.locked && !tree.inUse
        && !tree.nested && tree.status !== 'unavailable'
}

export function GitWorktreesPanel(props: {
    api: ApiClient
    machineId: string
    cwd: string
    onClose: () => void
}) {
    const { api, machineId, cwd, onClose } = props
    const { t } = useTranslation()
    const { addToast } = useToast()
    const navigate = useNavigate()
    const client = useQueryClient()
    const [creating, setCreating] = useState(false)
    const [branch, setBranch] = useState('')
    const [saving, setSaving] = useState<GitWorktree | null>(null)
    const [explain, setExplain] = useState<string | null>(null)
    const [cleanup, setCleanup] = useState<{ candidates: GitWorktree[]; batch: boolean } | null>(null)
    const [createdPath, setCreatedPath] = useState<string | null>(null)
    const manage = async (input: GitWorktreeRequest) => {
        const result = await api.manageGitWorktrees(machineId, input)
        if (!result.success) throw new Error(result.code ? t(`worktrees.${result.code}`) : result.error)
        return result
    }
    const query = useQuery({
        queryKey: queryKeys.machineGitWorktrees(machineId, cwd),
        queryFn: async () => {
            const result = await manage({ action: 'list', cwd })
            if (!('worktrees' in result)) throw new Error(t('worktrees.failed'))
            return result.worktrees
        },
        retry: false
    })
    const change = useMutation({
        mutationFn: async (input: Extract<GitWorktreeRequest, { action: 'create' | 'saveBranch' }>) => {
            const result = await manage(input)
            if (!('path' in result)) throw new Error(t('worktrees.failed'))
            return result.path
        },
        onSuccess(path, input) {
            setCreating(false)
            setCreatedPath(path)
            setExplain(null)
            addToast({ title: t(input.action === 'create' ? 'worktrees.created'
                : input.attach ? 'worktrees.attached' : 'worktrees.saved'), kind: 'success' })
            void client.invalidateQueries({ queryKey: queryKeys.machineGitBranch(machineId, path) })
            void client.invalidateQueries({ queryKey: queryKeys.machineGitBranches(machineId, cwd) })
        },
        onSettled() {
            void client.invalidateQueries({ queryKey: queryKeys.machineGitWorktrees(machineId, cwd) })
        },
        retry: false
    })
    const busy = change.isPending || query.isFetching
    const trees = query.data ?? []
    const current = trees.find(tree => tree.current)
    const ref = current?.branch ?? current?.head?.slice(0, 8) ?? 'HEAD'
    const eligible = trees.filter(safeToBatch)
    const startBranch = (target: GitWorktree | null) => {
        setSaving(target)
        setBranch('')
        change.reset()
        setCreating(true)
    }
    const branchTitle = !saving ? t('worktrees.new') : t(canAttach(saving) ? 'worktrees.attach' : 'worktrees.save')
    const sorted = [...trees].sort((a, b) => Number(b.path === createdPath) - Number(a.path === createdPath))

    return (
        <div data-git-worktrees>
            <div className="mb-2 flex flex-wrap items-center justify-between">
                <button type="button" className={actionButton} disabled={busy || !current} onClick={() => startBranch(null)}>
                    <Plus className="size-4" aria-hidden />{t('worktrees.new')}
                </button>
                {eligible.length > 0 && <button type="button" className={actionButton} disabled={busy || query.isError}
                    onClick={() => setCleanup({ candidates: eligible, batch: true })}>
                    {t('worktrees.batchCount', { count: eligible.length })}
                </button>}
                <button type="button" aria-label={t('worktrees.refresh')} className={iconButton}
                    disabled={busy} onClick={() => void query.refetch()}>
                    <RefreshCw className={`size-4 ${query.isFetching ? 'animate-spin' : ''}`} aria-hidden />
                </button>
            </div>
            {query.isPending ? <div className="grid min-h-28 place-items-center"><LoaderCircle className="size-5 animate-spin" /></div> : null}
            {query.isError ? <p className="px-3 py-4 text-sm text-[var(--app-hint)] [overflow-wrap:anywhere]" role="alert">{query.error.message}</p> : null}
            <ul className="divide-y divide-[var(--app-border)]">
                {sorted.map(tree => {
                    const Icon = tree.primary ? FolderGit2 : TreePine
                    const name = tree.bare ? t('worktrees.bare') : tree.branch ?? `${t('worktrees.detached')} · ${tree.head?.slice(0, 8)}`
                    const block = removalBlock(tree)
                    const detached = !tree.bare && !tree.branch && Boolean(tree.head)
                    const states = [
                        tree.primary && t('worktrees.primary'),
                        tree.inUse && t('worktrees.inUse'),
                        tree.locked && t('worktrees.locked'),
                        tree.prunable && t(tree.missing === false ? 'worktrees.unavailable' : 'worktrees.missing'),
                        detached && tree.retainedBy === null && t('worktrees.unique'),
                        detached && tree.retainedBy && t('worktrees.retainedShort', { branch: tree.retainedBy }),
                        !tree.prunable && !tree.bare && tree.status === 'unavailable' && t('worktrees.unavailable'),
                        tree.status === 'modified' && t('worktrees.changed'),
                        tree.status === 'ignored' && !tree.primary && !tree.current && t('worktrees.ignored')
                    ].filter(Boolean)
                    return (
                        <li key={tree.path} className="py-3" data-worktree-path={tree.path}>
                            <div className="flex min-w-0 items-center gap-2 px-2">
                                <Icon className="size-4 shrink-0 text-[var(--app-link)]" aria-hidden />
                                <span className="min-w-0 flex-1 text-[15px] font-semibold [overflow-wrap:anywhere]">{name}</span>
                                {tree.current ? <span className="shrink-0 rounded-full bg-[var(--app-subtle-bg)] px-2 py-1 text-xs font-medium text-[var(--app-link)]">{t('worktrees.current')}</span> : null}
                            </div>
                            <div className="mt-1 px-2 text-[13px] leading-5 text-[var(--app-hint)] [overflow-wrap:anywhere]">{tree.path}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-1">
                                <span className="min-w-0 flex-1 pl-2 text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">{states.join(' · ')}</span>
                                {detached && tree.nested !== undefined && <button type="button" className={actionButton}
                                    disabled={busy || query.isError} onClick={() => startBranch(tree)}>
                                    <GitBranchPlus className="size-4" aria-hidden />
                                    {t(canAttach(tree) ? 'worktrees.attach' : 'worktrees.save')}
                                </button>}
                                <button type="button" className={iconButton + (block ? ' opacity-60' : '')}
                                    disabled={busy || query.isError} title={block ? t('worktrees.' + block) : undefined}
                                    aria-label={`${t(tree.prunable ? 'worktrees.prune' : 'worktrees.remove')} · ${name}`}
                                    aria-expanded={block ? explain === tree.path : undefined}
                                    onClick={() => {
                                        if (block) setExplain(explain === tree.path ? null : tree.path)
                                        else setCleanup({ candidates: [tree], batch: false })
                                    }}>
                                    <Trash2 className="size-4" aria-hidden />
                                </button>
                                {!tree.bare && !tree.prunable && tree.status !== 'unavailable' ? (
                                    <button type="button" className={actionButton} disabled={busy || query.isError}
                                        aria-label={`${t('sessions.new')} · ${name}`}
                                        onClick={() => {
                                            onClose()
                                            void navigate({ to: '/sessions/new', search: { machineId, directory: tree.path } })
                                        }}>
                                        {t('sessions.new')}
                                    </button>
                                ) : null}
                            </div>
                            {block && explain === tree.path && <p role="status"
                                className="mx-2 mt-1 rounded-xl bg-[var(--app-subtle-bg)] px-3 py-2 text-sm">
                                {t('worktrees.' + block)}
                            </p>}
                        </li>
                    )
                })}
            </ul>
            <BottomDrawer open={creating} onOpenChange={setCreating} busy={change.isPending}
                title={branchTitle} inputDialog density="compact">
                <form onSubmit={event => {
                    event.preventDefault()
                    if (!branch.trim() || change.isPending) return
                    if (saving?.head) {
                        change.mutate({ action: 'saveBranch', cwd, branch: branch.trim(), path: saving.path,
                            head: saving.head, attach: canAttach(saving) })
                    } else if (!saving) change.mutate({ action: 'create', cwd, branch: branch.trim() })
                }}>
                    <input className="ios-form-control h-12 w-full px-3 text-base" data-drawer-initial-focus
                        value={branch} onChange={event => setBranch(event.target.value)}
                        placeholder={t('gitBranches.newPlaceholder')} aria-label={t('gitBranches.newPlaceholder')}
                        disabled={change.isPending} autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={128} />
                    <p className="mt-2 text-sm text-[var(--app-hint)] [overflow-wrap:anywhere]">{saving
                        ? t(canAttach(saving) ? 'worktrees.attachHint' : 'worktrees.saveHint', { ref: saving.head?.slice(0, 8) ?? '' })
                        : t('worktrees.base', { ref })}</p>
                    {change.isError ? <p className="mt-2 text-sm text-red-500 [overflow-wrap:anywhere]" role="alert">{change.error.message}</p> : null}
                    <div className="mt-4 flex justify-end gap-2">
                        <button type="button" className={actionButton} disabled={change.isPending} onClick={() => setCreating(false)}>{t('button.cancel')}</button>
                        <button type="submit" className="h-10 rounded-full bg-[var(--app-link)] px-4 text-sm font-medium text-white disabled:opacity-45" disabled={!branch.trim() || change.isPending}>
                            {change.isPending ? t('gitBranches.creating') : saving ? branchTitle : t('worktrees.create')}
                        </button>
                    </div>
                </form>
            </BottomDrawer>
            {cleanup && <WorktreeCleanup {...cleanup} api={api} machineId={machineId} cwd={cwd}
                onClose={() => setCleanup(null)}
                onRefresh={paths => {
                    setExplain(null)
                    for (const path of paths) void client.invalidateQueries({ queryKey: queryKeys.machineGitBranch(machineId, path) })
                    void client.invalidateQueries({ queryKey: queryKeys.machineGitWorktrees(machineId, cwd) })
                    void client.invalidateQueries({ queryKey: queryKeys.machineGitBranches(machineId, cwd) })
                }} />}
        </div>
    )
}
