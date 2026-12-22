import { RunnerSelect } from '@/components/RunnerSelect'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { WorkspaceFolderNameSchema } from '@hapi/protocol/schemas'
import { BottomDrawer } from './ui/BottomDrawer'
import { Button } from './ui/button'
import type { ApiClient } from '@/api/client'
import type { Machine, MachineDirectoryEntry } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'
import { ChevronRight, Folder, FolderPlus, Search } from 'lucide-react'

function FolderIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
    )
}

function GitIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <circle cx="12" cy="18" r="3" />
            <circle cx="6" cy="6" r="3" />
            <circle cx="18" cy="6" r="3" />
            <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
            <path d="M12 12v3" />
        </svg>
    )
}

function ChevronLeftIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <polyline points="15 18 9 12 15 6" />
        </svg>
    )
}

function RefreshIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
        </svg>
    )
}

function getMachineTitle(machine: Machine): string {
    if (machine.metadata?.displayName) return machine.metadata.displayName
    if (machine.metadata?.host) return machine.metadata.host
    return machine.id.slice(0, 8)
}

function getMachineRootsSummary(machine: Machine): string {
    const roots = machine.metadata?.workspaceRoots ?? []
    if (roots.length === 0) return ''
    if (roots.length === 1) return roots[0]
    return `${roots[0]} (+${roots.length - 1})`
}

function isWindowsStylePath(path: string): boolean {
    return /^[A-Za-z]:[\\/]/.test(path) || path.includes('\\')
}

function getPathSeparator(path: string): '/' | '\\' {
    return isWindowsStylePath(path) ? '\\' : '/'
}

function normalizePathForComparison(path: string): string {
    const normalized = path.replace(/[\\/]+/g, '/')
    if (/^[A-Za-z]:\/$/.test(normalized) || normalized === '/') {
        return normalized
    }
    if (/^[A-Za-z]:$/.test(normalized)) {
        return `${normalized}/`
    }
    return normalized.replace(/\/+$/, '')
}

function denormalizePath(path: string, sample: string): string {
    return getPathSeparator(sample) === '\\'
        ? path.replace(/\//g, '\\')
        : path
}

function joinPath(base: string, name: string): string {
    const normalizedBase = normalizePathForComparison(base)
    const joined = normalizedBase === '/' || /^[A-Za-z]:\/$/.test(normalizedBase)
        ? `${normalizedBase}${name}`
        : `${normalizedBase}/${name}`
    return denormalizePath(joined, base)
}

function parentPath(path: string): string {
    const normalizedPath = normalizePathForComparison(path)
    if (normalizedPath === '/' || /^[A-Za-z]:\/$/.test(normalizedPath)) {
        return denormalizePath(normalizedPath, path)
    }

    const idx = normalizedPath.lastIndexOf('/')
    const parent = idx <= 0 ? '/' : normalizedPath.slice(0, idx)
    const resolvedParent = /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent
    return denormalizePath(resolvedParent, path)
}

function isPathWithin(candidate: string, root: string): boolean {
    const c = normalizePathForComparison(candidate)
    const r = normalizePathForComparison(root)
    return c === r || c.startsWith(r.endsWith('/') ? r : `${r}/`)
}

function buildBreadcrumbs(currentPath: string, root: string): { label: string; path: string }[] {
    const normalizedRoot = normalizePathForComparison(root)
    const normalizedCurrent = normalizePathForComparison(currentPath)
    const rootLabel = (() => {
        if (normalizedRoot === '/') return '/'
        if (/^[A-Za-z]:\/$/.test(normalizedRoot)) return normalizedRoot.slice(0, 2)
        return normalizedRoot.split('/').pop() || normalizedRoot
    })()
    const relative = normalizedCurrent.slice(normalizedRoot.length).replace(/^\/+/, '')
    const crumbs: { label: string; path: string }[] = [{
        label: rootLabel,
        path: denormalizePath(normalizedRoot, root)
    }]
    if (!relative) return crumbs
    const parts = relative.split('/').filter(Boolean)
    let acc = normalizedRoot
    for (const part of parts) {
        acc = acc === '/' || /^[A-Za-z]:\/$/.test(acc)
            ? `${acc}${part}`
            : `${acc}/${part}`
        crumbs.push({ label: part, path: denormalizePath(acc, root) })
    }
    return crumbs
}

function CreateFolderButton(props: {
    api: ApiClient
    machineId: string
    path: string
    disabled: boolean
    onCreated: (name: string) => void
}) {
    const { t } = useTranslation()
    const formId = useId()
    const [open, setOpen] = useState(false)
    const [name, setName] = useState('')
    const create = useMutation({
        mutationFn: (name: string) => props.api.createMachineDirectory(props.machineId, { path: props.path, name }),
        retry: false,
        networkMode: 'always'
    })
    const parsed = WorkspaceFolderNameSchema.safeParse(name)
    const error = name.trim() && !parsed.success ? 'invalid'
        : create.isError ? 'failed' : create.data && !create.data.success ? create.data.error : null
    const title = t('browse.newFolder')
    return <>
        <button type="button" title={title} aria-label={title} disabled={props.disabled}
            className="flex size-11 shrink-0 items-center justify-center rounded text-[var(--app-link)] disabled:opacity-30"
            onClick={() => { create.reset(); setName(''); setOpen(true) }}>
            <FolderPlus size={18} aria-hidden="true" />
        </button>
        <BottomDrawer open={open} onOpenChange={setOpen} title={title} inputDialog busy={create.isPending}
            desktopClassName="max-w-sm" testId="create-folder-dialog"
            footer={<div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" disabled={create.isPending} onClick={() => setOpen(false)}>{t('button.cancel')}</Button>
                <Button type="submit" form={formId} disabled={props.disabled || !parsed.success || create.isPending}>
                    {create.isPending ? t('loading') : t('browse.create')}
                </Button>
            </div>}>
            <form id={formId} className="flex flex-col gap-3" onSubmit={event => {
                event.preventDefault()
                event.stopPropagation()
                if (props.disabled || !parsed.success || create.isPending) return
                create.mutate(parsed.data, { onSuccess: (result, folder) => {
                    if (!result.success) return
                    setOpen(false)
                    props.onCreated(folder)
                } })
            }}>
                <div className="break-all text-xs text-[var(--app-hint)]">{props.path}</div>
                <input data-drawer-initial-focus type="text" className="ios-form-control w-full px-3 py-2.5 text-base"
                    aria-label={t('browse.folderName')} placeholder={t('browse.folderName')} value={name}
                    autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={create.isPending}
                    onChange={event => { setName(event.target.value); create.reset() }} />
                {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t('browse.createError.' + error)}</p>}
            </form>
        </BottomDrawer>
    </>
}

export function WorkspaceBrowser(props: {
    api: ApiClient
    machines: Machine[]
    machinesLoading: boolean
    onStartSession: (machineId: string, directory: string) => void
    initialMachineId?: string
    actionLabel?: string
}) {
    const { t } = useTranslation()
    const [search, setSearch] = useState('')
    const { api, machines, machinesLoading, initialMachineId } = props
    const queryClient = useQueryClient()

    const [machineId, setMachineId] = useState<string | null>(initialMachineId ?? null)
    const [selectedRoot, setSelectedRoot] = useState<string | null>(null)
    const [currentPath, setCurrentPath] = useState<string | null>(null)
    const [entries, setEntries] = useState<MachineDirectoryEntry[]>([])
    const [isLoading, setIsLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        if (machines.length === 0) {
            if (machineId !== null) setMachineId(null)
            return
        }
        if (machineId && machines.find(m => m.id === machineId)) return
        // Honor an explicit initial machine before falling back to the
        // last-used or first-available machine.
        if (initialMachineId && machines.find(m => m.id === initialMachineId)) {
            setMachineId(initialMachineId)
            return
        }
        try {
            const lastUsed = localStorage.getItem('hapi:lastMachineId')
            const found = lastUsed ? machines.find(m => m.id === lastUsed) : null
            setMachineId(found ? found.id : machines[0].id)
        } catch {
            setMachineId(machines[0].id)
        }
    }, [machines, machineId, initialMachineId])

    const selectedMachine = useMemo(
        () => machineId ? machines.find(m => m.id === machineId) ?? null : null,
        [machineId, machines]
    )
    const workspaceRoots = useMemo(
        () => selectedMachine?.metadata?.workspaceRoots ?? [],
        [selectedMachine?.metadata?.workspaceRoots]
    )

    const loadSequence = useRef(0)
    useEffect(() => {
        setIsLoading(false)
        return () => { loadSequence.current++ }
    }, [machineId, selectedRoot])
    const loadDirectory = useCallback(async (path: string) => {
        if (!machineId) return
        const sequence = ++loadSequence.current
        setIsLoading(true)
        setError(null)
        try {
            const result = await api.listMachineDirectory(machineId, path)
            if (sequence !== loadSequence.current) return
            if (result.success && result.entries) {
                setEntries(result.entries)
                setCurrentPath(path)
            } else {
                setError(result.error ?? 'Failed to list directory')
                // CLI may have just pushed new metadata (e.g. workspaceRoots)
                // that we haven't picked up yet — refetch so the UI can
                // transition out of the no-root state if applicable.
                void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
            }
        } catch (e) {
            if (sequence !== loadSequence.current) return
            setError(e instanceof Error ? e.message : 'Failed to list directory')
            void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
        } finally {
            if (sequence === loadSequence.current) setIsLoading(false)
        }
    }, [api, machineId, queryClient])

    useEffect(() => {
        if (workspaceRoots.length === 0) {
            if (selectedRoot !== null) setSelectedRoot(null)
            return
        }
        if (selectedRoot && workspaceRoots.includes(selectedRoot)) return
        setSelectedRoot(workspaceRoots[0] ?? null)
    }, [workspaceRoots, selectedRoot])

    // Only load a root advertised by the current machine.
    const rootAvailable = !!selectedRoot && workspaceRoots.includes(selectedRoot)
    useEffect(() => {
        if (!machineId || !rootAvailable) return
        if (currentPath && isPathWithin(currentPath, selectedRoot)) return
        void loadDirectory(selectedRoot)
    }, [machineId, selectedRoot, rootAvailable, currentPath, loadDirectory])

    // 切换机器时才重置浏览状态；workspaceRoots 的刷新由上面的 effect
    // 只做 root 有效性校正，避免 metadata 更新时清空用户当前浏览位置。
    useEffect(() => {
        setSelectedRoot(workspaceRoots[0] ?? null)
        setCurrentPath(null)
        setEntries([])
        setError(null)
    }, [machineId])

    const handleEntryClick = useCallback((entry: MachineDirectoryEntry) => {
        if (entry.type !== 'directory' || !currentPath) return
        void loadDirectory(joinPath(currentPath, entry.name))
    }, [currentPath, loadDirectory])

    const handleGoUp = useCallback(() => {
        if (!currentPath || !selectedRoot) return
        if (normalizePathForComparison(currentPath) === normalizePathForComparison(selectedRoot)) return
        const parent = parentPath(currentPath)
        if (!isPathWithin(parent, selectedRoot)) return
        void loadDirectory(parent)
    }, [currentPath, selectedRoot, loadDirectory])

    const handleRefresh = useCallback(() => {
        if (currentPath) void loadDirectory(currentPath)
    }, [currentPath, loadDirectory])

    const handleStartSession = useCallback(() => {
        if (!machineId || !currentPath) return
        props.onStartSession(machineId, currentPath)
    }, [machineId, currentPath, props])

    const breadcrumbs = useMemo(() => {
        if (!currentPath || !selectedRoot) return []
        return buildBreadcrumbs(currentPath, selectedRoot)
    }, [currentPath, selectedRoot])

    const directories = useMemo(() => entries.filter(e => e.type === 'directory' && e.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [entries, search])
    useEffect(() => { setSearch('') }, [currentPath, machineId])
    const atRoot = !!(currentPath && selectedRoot && normalizePathForComparison(currentPath) === normalizePathForComparison(selectedRoot))

    const machineSelector = (
        <RunnerSelect machines={machines} value={machineId ?? ''} onChange={id => setMachineId(id || null)}
            loading={machinesLoading} format={m => {
                const roots = getMachineRootsSummary(m)
                return getMachineTitle(m) + (roots ? ' — ' + roots : '')
            }} />
    )

    // No machines connected
    if (machines.length === 0 && !machinesLoading) {
        return (
            <div className="flex flex-col h-full">
                <div className="px-3 py-2 border-b border-[var(--app-divider)]">{machineSelector}</div>
                <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
                    <div className="text-sm text-[var(--app-hint)]">{t('browse.noMachinesConnected')}</div>
                </div>
            </div>
        )
    }

    // Selected machine hasn't reported workspace roots — show an info state.
    // Browsing is opt-in, triggered by `--workspace-root`.
    if (selectedMachine && workspaceRoots.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <div className="px-3 py-2 border-b border-[var(--app-divider)]">{machineSelector}</div>
                <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
                    <div className="text-sm text-[var(--app-fg)] font-medium">{t('browse.noRootTitle')}</div>
                    <div className="max-w-md text-sm text-[var(--app-hint)]">{t('browse.noRootHint')}</div>
                    <code className="px-3 py-1.5 text-xs rounded bg-[var(--app-subtle-bg)] text-[var(--app-fg)]">
                        shapi runner start --workspace-root /path/a --workspace-root /path/b
                    </code>
                    <div className="text-xs text-[var(--app-hint)] mt-2">
                        {t('browse.noRootFooter')}
                    </div>
                </div>
            </div>
        )
    }

    return (
        <div className="file-browser-surface flex min-h-0 flex-col h-full p-4 gap-3">
            <div className="file-browser-group px-3 py-2">
                {machineSelector}

                {workspaceRoots.length > 1 && (
                    <div className="mt-2">
                        <select
                            value={selectedRoot ?? ''}
                            onChange={(e) => setSelectedRoot(e.target.value || null)}
                            className="w-full bg-transparent text-xs text-[var(--app-hint)] outline-none"
                        >
                            {workspaceRoots.map((root) => (
                                <option key={root} value={root}>
                                    {root}
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {currentPath && (
                    <div className="mt-2 flex items-center gap-1 text-xs">
                        <button
                            type="button"
                            onClick={handleGoUp}
                            disabled={atRoot}
                            className="shrink-0 size-11 flex items-center justify-center rounded text-[var(--app-link)] disabled:opacity-30"
                            title={t('browse.goUp')}
                        >
                            <ChevronLeftIcon className="h-4 w-4" />
                        </button>
                        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                            {breadcrumbs.map((crumb, i) => (
                                <span key={crumb.path} className="flex items-center gap-1 shrink-0">
                                    {i > 0 && <span className="text-[var(--app-hint)]">/</span>}
                                    <button
                                        type="button"
                                        onClick={() => void loadDirectory(crumb.path)}
                                        className={`min-h-11 ${i === breadcrumbs.length - 1 ? 'text-[var(--app-fg)] font-medium' : 'text-[var(--app-link)]'}`}
                                    >
                                        {crumb.label}
                                    </button>
                                </span>
                            ))}
                        </div>
                        {machineId && rootAvailable && <CreateFolderButton key={JSON.stringify([machineId, selectedRoot, currentPath])}
                            api={api} machineId={machineId} path={currentPath}
                            disabled={isLoading || !!error || !isPathWithin(currentPath, selectedRoot)}
                            onCreated={name => {
                                const child = joinPath(currentPath, name)
                                setEntries([])
                                setCurrentPath(child)
                                void loadDirectory(child)
                            }} />}
                        <button
                            type="button"
                            onClick={handleRefresh}
                            disabled={isLoading}
                            className="shrink-0 size-11 flex items-center justify-center rounded text-[var(--app-link)]"
                            title={t('browse.refresh')}
                        >
                            <RefreshIcon className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                        </button>
                    </div>
                )}
            </div>

            <label className="file-browser-search flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3">
                <Search className="h-4 w-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                <input value={search} onChange={event => setSearch(event.target.value)} aria-label={t('fileBrowser.searchDirectory')} placeholder={t('fileBrowser.searchDirectory')} className="min-w-0 flex-1 bg-transparent text-base outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]" />
            </label>
            {error && (
                <div className="px-3 py-2 text-sm text-red-600">{error}</div>
            )}

            <div className="min-h-0 flex-1 app-scroll-y">
                {isLoading && entries.length === 0 ? (
                    <div className="flex items-center justify-center py-8 text-sm text-[var(--app-hint)]">{t('loading')}</div>
                ) : directories.length === 0 ? (
                    <div className="flex items-center justify-center py-8 text-sm text-[var(--app-hint)]">{t('browse.empty')}</div>
                ) : (
                    <div className="file-browser-group">
                        {directories.map(entry => (
                            <button
                                key={entry.name}
                                type="button"
                                onClick={() => handleEntryClick(entry)}
                                className="file-browser-row"
                            >
                                <Folder className="h-5 w-5 text-[var(--app-link)] shrink-0" aria-hidden="true" />
                                <span className="min-w-0 flex-1 text-base text-[var(--app-fg)] truncate">{entry.name}</span>
                                {entry.isGitRepo && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-500/10 text-orange-500 font-medium shrink-0">git</span>
                                )}
                                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {currentPath && (
                <div className="shrink-0 py-2">
                    <div className="flex items-center gap-2">
                        <div className="flex-1 text-xs text-[var(--app-hint)] truncate" title={currentPath}>
                            {currentPath}
                        </div>
                        <button
                            type="button"
                            onClick={handleStartSession}
                            disabled={!machineId || !currentPath || isLoading || !!error}
                            className="min-h-11 px-4 py-2 text-sm rounded-xl bg-[var(--app-button)] text-[var(--app-button-text)] font-medium disabled:opacity-50 transition-colors hover:opacity-90"
                        >
                            {props.actionLabel ?? t('browse.startSession')}
                        </button>
                    </div>
                </div>
            )}
        </div>
    )
}
