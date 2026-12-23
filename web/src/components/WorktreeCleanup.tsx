import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { GitWorktree, GitWorktreeRequest } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'

export function removalBlock(tree: GitWorktree): string | null {
    if (tree.bare) return 'blockBare'
    if (tree.primary) return 'blockPrimary'
    if (tree.current) return 'blockCurrent'
    if (tree.inUse) return 'blockInUse'
    if (tree.locked) return 'blockLocked'
    if (tree.nested) return 'nested'
    if (!tree.head) return 'unavailable'
    if (tree.nested === undefined) return 'runnerUpdate'
    if (!tree.branch && !tree.retainedBy) return tree.retainedBy === null ? 'unretained' : 'unavailable'
    if (tree.prunable) return tree.missing ? null : 'blockExisting'
    if (tree.status === 'clean') return null
    if ((tree.status === 'modified' || tree.status === 'ignored') && tree.changes) return null
    return 'unavailable'
}

export function safeToBatch(tree: GitWorktree) {
    return !removalBlock(tree) && (tree.prunable || tree.status === 'clean')
}

function removalRequest(tree: GitWorktree, cwd: string, allowForce: boolean): GitWorktreeRequest {
    if (!tree.head || removalBlock(tree)) throw new Error('Protected worktree')
    const target = { cwd, path: tree.path, head: tree.head, branch: tree.branch }
    if (tree.prunable) return { action: 'prune', ...target }
    if (tree.status === 'clean') return { action: 'remove', ...target }
    if (!allowForce || !tree.changes) throw new Error('Unsafe batch removal')
    return { action: 'forceRemove', ...target, review: tree.changes.review }
}

export function WorktreeCleanup({ api, cwd, machineId, candidates, batch, onClose, onRefresh }: {
    api: ApiClient
    cwd: string
    machineId: string
    candidates: GitWorktree[]
    batch: boolean
    onClose: () => void
    onRefresh: (paths: string[]) => void
}) {
    const { t } = useTranslation()
    const { addToast } = useToast()
    const first = candidates[0]
    const force = !batch && !first.prunable && first.status !== 'clean'
    const stale = candidates.filter(tree => tree.prunable)
    const [selected, setSelected] = useState(() => new Set((batch ? stale : candidates).map(tree => tree.path)))
    const [confirm, setConfirm] = useState(!batch && !force)
    const [progress, setProgress] = useState(0)
    const [stopping, setStopping] = useState(false)
    const stop = useRef(false)
    useEffect(() => {
        stop.current = false
        return () => { stop.current = true }
    }, [])
    const targets = candidates.filter(tree => selected.has(tree.path))
    const cleanup = useMutation({
        mutationFn: async () => {
            const removed: string[] = []
            const errors: string[] = []
            // Each item gets fresh Hub and Runner session guards. Never upgrade a batch item to force.
            for (const [index, tree] of targets.entries()) {
                if (stop.current) break
                setProgress(index + 1)
                try {
                    const result = await api.manageGitWorktrees(machineId, removalRequest(tree, cwd, !batch && confirm && force))
                    if (result.success && 'path' in result && result.path === tree.path) removed.push(tree.path)
                    else errors.push(tree.path + ' · ' + (!result.success
                        ? result.code ? t('worktrees.' + result.code) : result.error : t('worktrees.failed')))
                } catch {
                    errors.push(tree.path + ' · ' + t('worktrees.unconfirmed'))
                    break
                }
            }
            return { removed, completed: removed.length, errors }
        },
        retry: false,
        onSuccess(result) {
            onRefresh(result.removed)
            if (result.errors.length || result.completed !== targets.length) return
            addToast({
                title: batch ? t('worktrees.cleaned', { count: result.completed })
                    : first.prunable ? t('worktrees.pruned') : t('worktrees.removed'),
                kind: 'success'
            })
            onClose()
        }
    })
    const pending = cleanup.isPending
    const done = cleanup.data
    const title = batch ? t('worktrees.batch') : force ? t('worktrees.force')
        : first.prunable ? t('worktrees.prune') : t('worktrees.removeConfirm')
    const summary = t('worktrees.selection', {
        directories: targets.filter(tree => !tree.prunable).length, records: targets.filter(tree => tree.prunable).length
    })
    const pick = (trees: GitWorktree[]) => setSelected(new Set(trees.map(tree => tree.path)))
    return <BottomDrawer open title={title} density="compact" desktopDialog desktopClassName="max-w-md" busy={pending}
        onOpenChange={open => { if (!open && !pending) onClose() }}
        footer={<div className="flex items-center justify-end gap-2">
            {done ? <Button onClick={onClose}>{t('button.close')}</Button> : pending ? <>
                <span role="status" className="mr-auto text-sm tabular-nums">{t('worktrees.processing', { index: progress, count: targets.length })}</span>
                {batch && <Button variant="secondary" disabled={stopping} onClick={() => {
                    stop.current = true
                    setStopping(true)
                }}>{t(stopping ? 'worktrees.stopping' : 'worktrees.stop')}</Button>}
            </> : <>
                <Button variant="secondary" onClick={onClose}>{t('button.cancel')}</Button>
                {confirm ? <Button variant="destructive" onClick={() => cleanup.mutate()}>
                    {t(force ? 'worktrees.deletePermanently' : batch ? 'worktrees.confirmClean'
                        : first.prunable ? 'worktrees.prune' : 'worktrees.remove')}
                </Button> : <Button disabled={!targets.length} onClick={() => setConfirm(true)}>
                    {batch ? t('worktrees.review', { count: targets.length }) : t('worktrees.continueForce')}
                </Button>}
            </>}
        </div>}>
        <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
            {done ? <>
                <p role="status">{t('worktrees.progressResult', { completed: done.completed, remaining: targets.length - done.completed })}</p>
                {done.errors.map(message => <p key={message} className="text-red-500">{message}</p>)}
            </> : batch ? <>
                <p>{confirm ? summary : t('worktrees.safeOnly')}</p>
                {!confirm && <div className="flex flex-wrap gap-x-4 text-[var(--app-link)]">
                    <button type="button" className="min-h-10" onClick={() => pick(selected.size === candidates.length ? [] : candidates)}>
                        {t(selected.size === candidates.length ? 'worktrees.clear' : 'worktrees.selectAll')}
                    </button>
                    {stale.length > 0 && <button type="button" className="min-h-10" onClick={() => pick(stale)}>
                        {t('worktrees.onlyStale', { count: stale.length })}
                    </button>}
                </div>}
                <ul className="divide-y divide-[var(--app-divider)]">
                    {(confirm ? targets : candidates).map(tree => <li key={tree.path}>
                        <label className="flex min-h-12 items-center gap-3 py-2">
                            {!confirm && <input type="checkbox" className="size-5 shrink-0" checked={selected.has(tree.path)}
                                onChange={event => {
                                    const next = new Set(selected)
                                    if (event.target.checked) next.add(tree.path)
                                    else next.delete(tree.path)
                                    setSelected(next)
                                }} />}
                            <span className="min-w-0 flex-1">
                                <span className="block font-medium">{tree.branch ?? tree.head?.slice(0, 8)}</span>
                                <span className="text-xs text-[var(--app-hint)]">{tree.path}</span>
                            </span>
                            <span className="shrink-0 text-xs text-[var(--app-hint)]">{t(tree.prunable ? 'worktrees.recordOnly' : 'worktrees.directory')}</span>
                        </label>
                    </li>)}
                </ul>
            </> : <>
                <div className="font-medium">{first.path}</div>
                {force && first.changes && <>
                    <p>{t('worktrees.changeCount', { modified: first.changes.modified, ignored: first.changes.ignored })}</p>
                    <p role="alert" className="font-medium text-red-600 dark:text-red-400">
                        {t(confirm ? 'worktrees.finalWarning' : 'worktrees.forceWarning')}
                    </p>
                </>}
                {first.prunable && <p>{t('worktrees.pruneHint')}</p>}
                {!first.prunable && first.branch && <p>{t('worktrees.keepBranch', { branch: first.branch })}</p>}
                {!first.branch && <p>{t('worktrees.retained', { branch: first.retainedBy ?? '' })}</p>}
            </>}
        </div>
    </BottomDrawer>
}
