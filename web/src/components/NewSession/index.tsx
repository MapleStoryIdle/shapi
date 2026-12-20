import { RunnerGlyph } from '@/components/RunnerSelect'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from 'react'
import { getPermissionModeOptionsForFlavor } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import type { AttachmentMetadata, Machine, PermissionMode, SessionSummary } from '@/types/api'
import { Check, ChevronDown, ChevronRight, Folder, GitBranch, SlidersHorizontal } from 'lucide-react'
import { makeClientSideId } from '@/lib/messages'
import { randomId } from '@/lib/randomId'
import { getPermissionCopy, PermissionModeChoices, PermissionModeIcon, ToolbarMenu } from '@/components/AssistantChat/ComposerButtons'
import { AgentFlavorIcon } from '@/components/AgentFlavorIcon'
import { FirstMessageComposer } from './FirstMessageComposer'
import { usePlatform } from '@/hooks/usePlatform'
import { useMachinePathsExists } from '@/hooks/useMachinePathsExists'
import { sendFirstMessage } from '@/hooks/mutations/useSendMessage'
import { useSpawnSession } from '@/hooks/mutations/useSpawnSession'
import { GitBranchesDrawer } from '@/components/GitBranchesDrawer'
import { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import { useCodexModels } from '@/hooks/queries/useCodexModels'
import { useCursorModelsForMachine } from '@/hooks/queries/useCursorModelsForMachine'
import { useOpencodeModelsForCwd } from '@/hooks/queries/useOpencodeModelsForCwd'
import { useSessions } from '@/hooks/queries/useSessions'
import { useActiveSuggestions, type Suggestion } from '@/hooks/useActiveSuggestions'
import { useDirectorySuggestions } from '@/hooks/useDirectorySuggestions'
import { useRecentPaths } from '@/hooks/useRecentPaths'
import { useTranslation } from '@/lib/use-translation'
import {
    buildNewSessionCursorPickerState,
    isCursorEffortWireAllowed,
    resolveCursorBaseFromWire,
    resolveNewSessionCursorBaseSelectValue,
    resolveNewSessionCursorEffortSelectValue,
    resolveWireIdForBaseChange,
    shouldShowCursorModelsUnavailable
} from './newSessionCursorModels'
import { buildCursorEffortPickerOptions, resolveCursorVariantOptions } from '@/lib/cursorModelOptions'
import {
    clearNewSessionFormDraft,
    loadNewSessionFormDraft,
    newSessionDraftMatchesProject,
    shouldRestoreNewSessionFormDraft
} from './newSessionFormDraft'
import {
    CODEX_REASONING_EFFORT_OPTIONS,
    isNewSessionAgentAvailable,
    type AgentType,
    type ClaudeEffort,
    type NewSessionReasoningEffort,
    type SessionType
} from './types'
import { AgentSelector } from './AgentSelector'
import { DirectorySection } from './DirectorySection'
import { DirectoryPickerDrawer } from '@/components/DirectoryPickerDrawer'
import { ModelSelector } from './ModelSelector'
import { OpencodeModelSelector } from './OpencodeModelSelector'
import { ClaudeEffortSelector } from './ClaudeEffortSelector'
import { shouldEnableOpencodeModelDiscovery } from './opencodeModelsGate'
import { ReasoningEffortSelector } from './ReasoningEffortSelector'
import {
    loadPreferredModel,
    loadPreferredReasoningEffort,
    saveProjectLaunchPreferences,
} from './preferences'
import { useProjectLaunchPreferences } from './useProjectLaunchPreferences'
import { formatRunnerSpawnError } from '../../utils/formatRunnerSpawnError'

type Trigger = 'project' | 'path' | 'machine' | 'model' | 'effort' | 'settings'
type Panel = Trigger | 'permission'

const panelWidths = { project: 336, path: 384, machine: 280, model: 264, effort: 204, settings: 336, permission: 336 }

type CreatedSession = {
    sessionId: string
    localId: string
    uploads: Map<File, AttachmentMetadata>
}

const emptySessions: SessionSummary[] = []
const machineName = (machine: Machine) => machine.metadata?.displayName || machine.metadata?.host || machine.id.slice(0, 8)
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
const pickerClass = 'flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-2 text-sm hover:bg-[var(--app-subtle-bg)] aria-expanded:bg-[var(--app-subtle-bg)] disabled:opacity-60'
const optionClass = 'flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--app-subtle-bg)] aria-pressed:bg-[var(--app-subtle-bg)] disabled:opacity-50'

function ProjectBranch({ api, machineId, cwd, disabled }: {
    api: ApiClient; machineId: string; cwd: string; disabled: boolean
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const git = useMachineGitBranch(api, machineId, cwd, true, { staleTime: 0 })
    if (git.repositoryState !== 'git' && !open) return null
    const branch = git.tracking?.head === '(detached)'
        ? [t('files.branch.detached'), git.tracking.oid?.slice(0, 7)].filter(Boolean).join(' ')
        : git.branch || t('gitBranches.title')
    const tracking = git.tracking?.upstream ? git.tracking : null
    const status = git.conflicted ? t('gitCodeBlock.status.conflicted') : git.isDirty ? t('recentCodex.gitDirty') : null
    const title = [
        branch, git.isWorktree && t('newSession.type.worktree'), status,
        tracking?.ahead ? t('inspector.ahead', { n: tracking.ahead }) : null,
        tracking?.behind ? t('inspector.behind', { n: tracking.behind }) : null
    ].filter(Boolean).join(' · ')
    return <>
        <div className="flex min-w-0 max-w-[46%] justify-center @max-[29rem]:order-last @max-[29rem]:max-w-full @max-[29rem]:basis-full">
            <button type="button" disabled={disabled} title={title} aria-label={title}
                aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
                className={pickerClass}>
                <GitBranch aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{branch}</span>
                {status && <span className={git.conflicted ? 'text-red-500' : 'text-amber-500'}>{git.conflicted ? '!' : '*'}</span>}
                {tracking?.ahead ? <span className="shrink-0 text-xs tabular-nums">↑{tracking.ahead}</span> : null}
                {tracking?.behind ? <span className="shrink-0 text-xs tabular-nums">↓{tracking.behind}</span> : null}
            </button>
        </div>
        {open && <GitBranchesDrawer api={api} machineId={machineId} cwd={cwd} open onOpenChange={setOpen} />}
    </>
}

export function NewSession(props: {
    api: ApiClient
    machines: Machine[]
    isLoading?: boolean
    onSuccess: (sessionId: string) => void
    shareTransferId?: string
    initialDirectory?: string
    initialMachineId?: string
}) {
    const { haptic } = usePlatform()
    const { t } = useTranslation()
    const { spawnSession } = useSpawnSession(props.api)
    const { sessions } = useSessions(props.api)
    const [menu, setMenu] = useState<{ trigger: Trigger; panel: Panel } | null>(null)
    const panel = menu?.panel
    const anchorRef = useRef<HTMLButtonElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const keyboardMenu = useRef(false)
    const closePanel = useCallback(() => {
        setMenu(null)
        if (keyboardMenu.current) anchorRef.current?.focus({ preventScroll: true })
    }, [])
    function triggerProps(trigger: Trigger, target: Panel = trigger) {
        return {
            'aria-haspopup': 'dialog' as const,
            'aria-expanded': menu?.trigger === trigger,
            onMouseDown: (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
            onClick: (event: MouseEvent<HTMLButtonElement>) => {
                anchorRef.current = event.currentTarget
                keyboardMenu.current = event.detail === 0
                setMenu(menu?.trigger === trigger ? null : { trigger, panel: target })
            }
        }
    }
    // Submenus keep the original button as their anchor, not a row that unmounts.
    function openSubmenu(next: 'permission' | 'path') {
        setMenu(current => current && { ...current, panel: next })
    }
    useEffect(() => {
        if (!panel) return
        const onEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) closePanel()
        }
        document.addEventListener('keydown', onEscape)
        // ToolbarMenu is hidden for the first layout pass while it measures the anchor.
        const frame = keyboardMenu.current ? requestAnimationFrame(() => {
            const content = contentRef.current
            const target = content?.querySelector<HTMLElement>('button[aria-pressed=true]:enabled')
                ?? content?.querySelector<HTMLElement>('button:enabled,input[type=text]:enabled')
            target?.focus()
        }) : null
        return () => {
            if (frame !== null) cancelAnimationFrame(frame)
            document.removeEventListener('keydown', onEscape)
        }
    }, [panel, closePanel])
    const [busy, setBusy] = useState(false)
    const [created, setCreated] = useState<CreatedSession | null>(null)
    const sending = useRef(false)
    const mounted = useRef(false)
    useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
    }, [])
    const isFormDisabled = Boolean(busy || created || props.isLoading)
    const { getRecentPaths, addRecentPath, getLastUsedMachineId, setLastUsedMachineId } = useRecentPaths()
    const [machineId, setMachineId] = useState<string | null>(props.initialMachineId ?? null)
    const [directory, setDirectory] = useState(props.initialDirectory ?? '')
    const { preferences, projectKey, updatePreferences } = useProjectLaunchPreferences(machineId, directory)
    const { agent, model, effort } = preferences
    const setModel = useCallback((model: string) => updatePreferences({ model }), [updatePreferences])
    const setEffort = useCallback((effort: ClaudeEffort) => updatePreferences({ effort }), [updatePreferences])
    const setModelReasoningEffort = useCallback((modelReasoningEffort: NewSessionReasoningEffort) => (
        updatePreferences({ modelReasoningEffort })
    ), [updatePreferences])
    const [directoryBrowserOpen, setDirectoryBrowserOpen] = useState(false)
    const [suppressSuggestions, setSuppressSuggestions] = useState(false)
    const [isDirectoryFocused, setIsDirectoryFocused] = useState(false)
    const [cursorSelectedBase, setCursorSelectedBase] = useState('auto')
    const pendingCursorBaseRef = useRef<string | null>(null)
    const permissions = getPermissionModeOptionsForFlavor(agent)
    const [permissionSelection, setPermissionSelection] = useState<{ projectKey: string | null; mode: PermissionMode } | null>(null)
    const permissionMode = permissionSelection && permissionSelection.projectKey === projectKey ? permissionSelection.mode : 'default'
    const setPermissionMode = useCallback((mode: PermissionMode) => {
        setPermissionSelection(mode === 'default' ? null : { projectKey, mode })
    }, [projectKey])
    useEffect(() => {
        setPermissionSelection(current => current?.projectKey === projectKey ? current : null)
    }, [projectKey])
    const [sessionType, setSessionType] = useState<SessionType>('simple')
    const [worktreeName, setWorktreeName] = useState('')
    const [directoryCreationConfirmed, setDirectoryCreationConfirmed] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const worktreeInputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (sessionType === 'worktree') {
            worktreeInputRef.current?.focus()
        }
    }, [sessionType])

    const restoredFromBrowseRef = useRef(false)
    useEffect(() => {
        if (restoredFromBrowseRef.current) {
            return
        }
        if (!shouldRestoreNewSessionFormDraft({
            initialDirectory: props.initialDirectory,
            initialMachineId: props.initialMachineId
        })) {
            return
        }
        const draft = loadNewSessionFormDraft()
        if (!draft) {
            return
        }
        if (!machineId || !projectKey) return
        if (!newSessionDraftMatchesProject(draft, machineId, directory)) {
            clearNewSessionFormDraft()
            return
        }
        restoredFromBrowseRef.current = true
        if (!isNewSessionAgentAvailable(draft.agent)) {
            clearNewSessionFormDraft()
            return
        }
        updatePreferences({
            agent: draft.agent,
            model: draft.model,
            effort: draft.effort,
            modelReasoningEffort: draft.modelReasoningEffort
        })
        setCursorSelectedBase(draft.cursorSelectedBase)
        setSessionType(draft.sessionType)
        setWorktreeName(draft.worktreeName)
        clearNewSessionFormDraft()
    }, [
        props.initialDirectory,
        props.initialMachineId,
        machineId,
        directory,
        projectKey,
        updatePreferences
    ])

    // A directory supplied by a project link belongs to that Runner only.
    const [useRecentDirectory, setUseRecentDirectory] = useState(!props.initialDirectory)
    useEffect(() => {
        if (props.isLoading || machineId) return
        const online = props.machines.filter(machine => machine.active)
        const last = getLastUsedMachineId()
        setMachineId((online.find(machine => machine.id === last) ?? online[0])?.id ?? null)
    }, [props.isLoading, props.machines, machineId, getLastUsedMachineId])

    function changeMachine(id: string) {
        if (id === machineId) return
        setMachineId(id)
        setDirectory('')
        setUseRecentDirectory(true)
        setPermissionMode('default')
        setError(null)
    }

    const selectedMachine = useMemo(
        () => (machineId ? props.machines.find((machine) => machine.id === machineId) ?? null : null),
        [machineId, props.machines]
    )
    const codexModelsState = useCodexModels({
        api: props.api,
        machineId,
        enabled: agent === 'codex' && Boolean(machineId)
    })
    const [opencodeSelectedModel, setOpencodeSelectedModel] = useState<string | null>(null)
    const runnerSpawnError = useMemo(
        () => formatRunnerSpawnError(selectedMachine),
        [selectedMachine]
    )
    const codexModelOptions = useMemo(() => {
        const options = [{ value: 'auto', label: t('newSession.defaultModel') }]
        for (const codexModel of codexModelsState.models) {
            options.push({
                value: codexModel.id,
                label: codexModel.displayName
            })
        }
        if (model !== 'auto' && !options.some((option) => option.value === model)) {
            options.splice(1, 0, { value: model, label: model })
        }
        return options
    }, [codexModelsState.models, model, t])
    const codexReasoningEffortOptions = useMemo(() => {
        const selectedModel = model === 'auto'
            ? codexModelsState.models.find((candidate) => candidate.isDefault) ?? codexModelsState.models[0]
            : codexModelsState.models.find((candidate) => candidate.id === model)
        const supportedEfforts = selectedModel?.supportedReasoningEfforts
        if (!supportedEfforts?.length) {
            return undefined
        }

        const supportedEffortSet = new Set(supportedEfforts)
        return CODEX_REASONING_EFFORT_OPTIONS.filter((option) => (
            option.value === 'default' || supportedEffortSet.has(option.value)
        ))
    }, [codexModelsState.models, model])

    // A late catalog may rule out an effort for this model. Derive the
    // effective value without overwriting the explicit draft or another project.
    const modelReasoningEffort = agent === 'codex' && codexReasoningEffortOptions
        && !codexReasoningEffortOptions.some((option) => option.value === preferences.modelReasoningEffort)
        ? 'default' : preferences.modelReasoningEffort
    const cursorModelsState = useCursorModelsForMachine({
        api: props.api,
        machineId,
        enabled: agent === 'cursor' && Boolean(machineId)
    })
    const cursorPicker = useMemo(
        () => buildNewSessionCursorPickerState(
            cursorModelsState.availableModels,
            model,
            cursorModelsState.cliModelSkus
        ),
        [cursorModelsState.availableModels, cursorModelsState.cliModelSkus, model]
    )

    const cursorBaseSelectValue = useMemo(
        () => resolveNewSessionCursorBaseSelectValue(cursorPicker, cursorSelectedBase),
        [cursorPicker, cursorSelectedBase]
    )

    const cursorVariantOptions = useMemo(() => {
        if (cursorPicker.mode !== 'dual') {
            return cursorPicker.effortOptions
        }
        const baseKey = cursorBaseSelectValue !== 'auto'
            ? cursorBaseSelectValue
            : cursorPicker.baseKey
        return buildCursorEffortPickerOptions(resolveCursorVariantOptions(baseKey ?? null, cursorPicker.catalog))
    }, [cursorPicker, cursorBaseSelectValue])

    const cursorVariantSelectOptions = useMemo(() => {
        if (cursorVariantOptions.length === 0) {
            return []
        }
        return [
            { value: 'auto', label: t('newSession.model.selectVariant') },
            ...cursorVariantOptions
        ]
    }, [cursorVariantOptions, t])

    const cursorEffortSelectValue = useMemo(
        () => resolveNewSessionCursorEffortSelectValue(model, cursorVariantOptions),
        [model, cursorVariantOptions]
    )

    useEffect(() => {
        if (agent !== 'cursor' || cursorModelsState.isLoading) {
            return
        }
        if (model === 'auto' && cursorSelectedBase !== 'auto') {
            return
        }
        if (model === 'auto') {
            return
        }
        const base = resolveCursorBaseFromWire(model, cursorPicker.catalog)
        if (cursorSelectedBase === base) {
            return
        }
        setCursorSelectedBase(base)
    }, [
        agent,
        model,
        cursorModelsState.isLoading,
        cursorPicker.catalog,
        cursorSelectedBase
    ])

    const showCursorVariantPicker = cursorPicker.mode === 'dual' && cursorVariantOptions.length > 1

    useEffect(() => {
        if (agent !== 'cursor' || cursorModelsState.isLoading) {
            return
        }
        const pendingBase = pendingCursorBaseRef.current
        if (!pendingBase) {
            return
        }
        if (cursorPicker.catalog.variantsByBase.size === 0) {
            return
        }
        pendingCursorBaseRef.current = null
        if (pendingBase === 'auto') {
            setModel('auto')
            return
        }
        setModel(resolveWireIdForBaseChange(pendingBase, cursorPicker.catalog, model) ?? 'auto')
    }, [
        agent,
        cursorModelsState.isLoading,
        cursorPicker.catalog,
        model,
        setModel
    ])
    const cursorModelPickersDisabled = isFormDisabled
        || Boolean(cursorModelsState.error)
        || cursorModelsState.isLoading
        || !machineId
    const cursorModelsUnavailable = shouldShowCursorModelsUnavailable({
        agent,
        isLoading: cursorModelsState.isLoading,
        error: cursorModelsState.error,
        availableModels: cursorModelsState.availableModels
    })

    const recentPaths = useMemo(
        () => getRecentPaths(machineId),
        [getRecentPaths, machineId]
    )

    useEffect(() => {
        if (!useRecentDirectory || !machineId) return
        const path = recentPaths[0] || sessions
            .filter(session => session.metadata?.machineId === machineId && session.metadata.path)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.metadata?.path
        if (!path) return
        setDirectory(path)
        setUseRecentDirectory(false)
    }, [useRecentDirectory, machineId, recentPaths, sessions])

    const trimmedDirectory = directory.trim()
    const deferredDirectory = useDeferredValue(trimmedDirectory)
    const allPaths = useDirectorySuggestions(machineId, sessions.length ? sessions : emptySessions, recentPaths)

    const pathsToCheck = useMemo(
        () => Array.from(new Set([
            ...(deferredDirectory ? [deferredDirectory] : []),
            ...allPaths
        ])).slice(0, 1000),
        [allPaths, deferredDirectory]
    )

    const { pathExistence, checkPathsExists } = useMachinePathsExists(props.api, machineId, pathsToCheck)

    const verifiedPaths = useMemo(
        () => allPaths.filter((path) => pathExistence[path]),
        [allPaths, pathExistence]
    )

    const deferredDirectoryExists = deferredDirectory
        ? pathExistence[deferredDirectory]
        : undefined
    const opencodeModelsState = useOpencodeModelsForCwd({
        api: props.api,
        machineId,
        cwd: deferredDirectory,
        // Gate on positive existence: typing partial paths must not spawn an
        // expensive `opencode acp` probe for a non-existent cwd while the
        // existence check is in flight.
        enabled: shouldEnableOpencodeModelDiscovery({
            agent,
            machineId,
            cwd: deferredDirectory,
            cwdExists: deferredDirectoryExists,
        })
    })
    useEffect(() => {
        // Auto-pick the OpenCode default model when discovery finishes, so the
        // form has a sensible value if the user hits Enter without scrolling.
        if (agent !== 'opencode') return
        if (opencodeSelectedModel !== null) return
        const fallback = opencodeModelsState.currentModelId
            ?? opencodeModelsState.availableModels[0]?.modelId
            ?? null
        if (fallback) {
            setOpencodeSelectedModel(fallback)
        }
    }, [agent, opencodeSelectedModel, opencodeModelsState.currentModelId, opencodeModelsState.availableModels])
    useEffect(() => {
        // Reset selection when agent / machine / directory changes; new probe = new defaults.
        setOpencodeSelectedModel(null)
    }, [agent, machineId, deferredDirectory])

    const currentDirectoryExists = trimmedDirectory ? pathExistence[trimmedDirectory] : undefined
    const needsDirectoryCreationWarning = sessionType === 'simple' && trimmedDirectory !== '' && currentDirectoryExists === false
    const missingWorktreeDirectory = sessionType === 'worktree' && trimmedDirectory !== '' && currentDirectoryExists === false
    const directoryStatusMessage = missingWorktreeDirectory
        ? t('session.directoryMissingWorktree')
        : needsDirectoryCreationWarning
            ? (
                directoryCreationConfirmed
                    ? t('session.directoryMissingSimpleConfirm')
                    : t('session.directoryMissingSimple')
            )
            : null
    const directoryStatusTone = missingWorktreeDirectory ? 'error' : needsDirectoryCreationWarning ? 'warning' : null
    const sendLabel = needsDirectoryCreationWarning && directoryCreationConfirmed
        ? t('newSession.confirmDirectory')
        : t('composer.send')

    useEffect(() => {
        setDirectoryCreationConfirmed(false)
    }, [machineId, sessionType, trimmedDirectory])

    const getSuggestions = useCallback(async (query: string): Promise<Suggestion[]> => {
        const lowered = query.toLowerCase()
        return verifiedPaths
            .filter((path) => path.toLowerCase().includes(lowered))
            .slice(0, 8)
            .map((path) => ({
                key: path,
                text: path,
                label: path
            }))
    }, [verifiedPaths])

    const activeQuery = (!isDirectoryFocused || suppressSuggestions) ? null : directory

    const [suggestions, selectedIndex, moveUp, moveDown, clearSuggestions] = useActiveSuggestions(
        activeQuery,
        getSuggestions,
        { allowEmptyQuery: true, autoSelectFirst: false }
    )

    const handleAgentChange = useCallback((nextAgent: AgentType) => {
        if (agent === nextAgent || !isNewSessionAgentAvailable(nextAgent)) return
        setPermissionMode('default')
        updatePreferences({
            agent: nextAgent,
            model: loadPreferredModel(nextAgent),
            effort: 'auto',
            modelReasoningEffort: loadPreferredReasoningEffort(nextAgent)
        })
        setCursorSelectedBase('auto')
        pendingCursorBaseRef.current = null
    }, [agent, setPermissionMode, updatePreferences])

    const handleCursorBaseChange = useCallback((baseKey: string) => {
        if (baseKey === 'auto') {
            pendingCursorBaseRef.current = null
            setCursorSelectedBase('auto')
            setModel('auto')
            return
        }
        setCursorSelectedBase(baseKey)
        if (cursorModelsState.isLoading || cursorPicker.catalog.variantsByBase.size === 0) {
            pendingCursorBaseRef.current = baseKey
            return
        }
        pendingCursorBaseRef.current = null
        setModel(resolveWireIdForBaseChange(baseKey, cursorPicker.catalog, model) ?? 'auto')
    }, [cursorModelsState.isLoading, cursorPicker.catalog, model, setModel])

    const handleCursorEffortChange = useCallback((wireId: string) => {
        if (wireId === 'auto') {
            setModel('auto')
            return
        }
        const baseKey = cursorSelectedBase !== 'auto'
            ? cursorSelectedBase
            : cursorPicker.baseKey
        if (baseKey && !isCursorEffortWireAllowed(wireId, cursorPicker.catalog, baseKey)) {
            return
        }
        setModel(wireId)
    }, [cursorPicker.catalog, cursorPicker.baseKey, cursorSelectedBase, setModel])

    const handleChooseFolderClick = useCallback(() => {
        setSuppressSuggestions(true)
        setMenu(null)
        setDirectoryBrowserOpen(true)
    }, [])

    const handlePathClick = useCallback((path: string) => {
        setUseRecentDirectory(false)
        setDirectory(path)
        setError(null)
        closePanel()
    }, [closePanel])

    const handleSuggestionSelect = useCallback((index: number) => {
        const suggestion = suggestions[index]
        if (suggestion) {
            setUseRecentDirectory(false)
            setDirectory(suggestion.text)
            clearSuggestions()
            setSuppressSuggestions(true)
        }
    }, [suggestions, clearSuggestions])

    const handleDirectoryChange = useCallback((value: string) => {
        setUseRecentDirectory(false)
        setSuppressSuggestions(false)
        setDirectory(value)
        setError(null)
    }, [])

    const handleDirectoryFocus = useCallback(() => {
        setSuppressSuggestions(false)
        setIsDirectoryFocused(true)
    }, [])

    const handleDirectoryBlur = useCallback(() => {
        setIsDirectoryFocused(false)
    }, [])

    const handleDirectoryKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (suggestions.length === 0) return

        if (event.key === 'ArrowUp') {
            event.preventDefault()
            moveUp()
        }

        if (event.key === 'ArrowDown') {
            event.preventDefault()
            moveDown()
        }

        if (event.key === 'Enter' || event.key === 'Tab') {
            if (selectedIndex >= 0) {
                event.preventDefault()
                handleSuggestionSelect(selectedIndex)
            }
        }

        if (event.key === 'Escape') {
            event.preventDefault()
            clearSuggestions()
        }
    }, [suggestions, selectedIndex, moveUp, moveDown, clearSuggestions, handleSuggestionSelect])

    async function createSession(): Promise<CreatedSession | null> {
        if (!machineId || !selectedMachine?.active || !trimmedDirectory) return null
        const existsResult = await checkPathsExists([trimmedDirectory])
        if (!mounted.current) return null
        const directoryExists = existsResult[trimmedDirectory]
        if (typeof directoryExists !== 'boolean') throw new Error(t('newSession.pathCheckFailed'))

        if (sessionType === 'worktree' && !directoryExists) {
            haptic.notification('error')
            setError(t('session.directoryMissingWorktree'))
            return null
        }

        if (sessionType === 'simple' && !directoryExists && !directoryCreationConfirmed) {
            setDirectoryCreationConfirmed(true)
            return null
        }

        if (
            agent === 'cursor'
            && cursorPicker.mode === 'dual'
            && cursorBaseSelectValue !== 'auto'
            && cursorVariantOptions.length > 1
            && !cursorVariantOptions.some((option) => option.value === model)
        ) {
            haptic.notification('error')
            setError(t('newSession.model.selectVariant'))
            return null
        }

        const resolvedModel = agent === 'opencode'
            ? (opencodeSelectedModel ?? undefined)
            : (model !== 'auto' ? model : undefined)
        const resolvedEffort = agent === 'claude' && effort !== 'auto' ? effort : undefined
        const resolvedModelReasoningEffort = (agent === 'codex' || agent === 'opencode') && modelReasoningEffort !== 'default'
            ? modelReasoningEffort
            : undefined
        const result = await spawnSession({
            machineId,
            directory: trimmedDirectory,
            agent,
            model: resolvedModel,
            effort: resolvedEffort,
            modelReasoningEffort: resolvedModelReasoningEffort,
            permissionMode: permissions.length ? permissionMode : undefined,
            sessionType,
            worktreeName: sessionType === 'worktree' ? (worktreeName.trim() || undefined) : undefined
        })

        if (result.type !== 'success') throw new Error(result.message)
        saveProjectLaunchPreferences(projectKey, {
            agent,
            model: resolvedModel ?? 'auto',
            effort: resolvedEffort ?? 'auto',
            modelReasoningEffort: resolvedModelReasoningEffort ?? 'default'
        })
        clearNewSessionFormDraft()
        setLastUsedMachineId(machineId)
        addRecentPath(machineId, trimmedDirectory)
        return { sessionId: result.sessionId, localId: makeClientSideId('local'), uploads: new Map() }
    }

    // Creating the session and sending the first message are separate requests.
    // A failed upload or a lost send response must never cause another spawn.
    async function handleSend(text: string, files: File[]) {
        if (sending.current || (!text.trim() && !files.length)) return
        sending.current = true
        setBusy(true)
        setError(null)
        let staged = false
        try {
            const target = created ?? await createSession()
            if (!target) return
            setCreated(target)
            const attachments: AttachmentMetadata[] = []
            for (const file of files) {
                let attachment = target.uploads.get(file)
                if (!attachment) {
                    const mimeType = file.type || 'application/octet-stream'
                    const upload = await props.api.uploadFile(target.sessionId, file.name, file, mimeType)
                    if (!upload.success || !upload.path) throw new Error(t('newSession.uploadFailed'))
                    attachment = { id: randomId(), filename: file.name, mimeType, path: upload.path, size: file.size }
                    target.uploads.set(file, attachment)
                }
                attachments.push(attachment)
            }
            void sendFirstMessage(props.api, {
                sessionId: target.sessionId, text, localId: target.localId, createdAt: Date.now(),
                attachments: attachments.length ? attachments : undefined
            })
            staged = true
            if (mounted.current) props.onSuccess(target.sessionId)
        } catch (e) {
            haptic.notification('error')
            setError(e instanceof Error ? e.message : t('newSession.quickCreate.failed.title'))
        } finally {
            if (!staged) {
                sending.current = false
                setBusy(false)
            }
        }
    }

    const canSend = Boolean(created || (selectedMachine?.active && trimmedDirectory && !isFormDisabled && !missingWorktreeDirectory))
    const effortOptions = codexReasoningEffortOptions ?? CODEX_REASONING_EFFORT_OPTIONS.filter(option => option.value !== 'persistent')
    const effortLabel = (value: NewSessionReasoningEffort) => value === 'default'
        ? t('newSession.defaultEffort') : value === 'persistent' ? t('newSession.persistent') : t('monitors.reasoning.' + value)
    const modelLabel = codexModelOptions.find(option => option.value === model)?.label ?? model
    const panelTitles = {
        machine: 'newSession.machine', project: 'newSession.project', path: 'newSession.editPath',
        settings: 'newSession.runConfig', model: 'newSession.model', effort: 'newSession.reasoningEffort',
        permission: 'misc.permissionMode'
    }
    const permissionTitle = getPermissionCopy(permissionMode, permissionMode, t).title
    const offline = !props.isLoading && !selectedMachine?.active
    const status = error ?? (created ? null : offline
        ? t(props.machines.some(machine => machine.active) ? 'newSession.offline' : 'skills.noOnlineRunners')
        : directoryStatusMessage)

    return (
        <div className="app-scroll-y flex min-h-0 flex-1 flex-col px-3 sm:px-6"
            style={{ paddingBottom: 'calc(var(--app-floating-bottom-offset, 0px) + var(--app-composer-safe-area-bottom) + var(--app-composer-expanded-keyboard-offset))' }}>
            <div className="grow-[1.6] sm:grow-[0.9] [[data-app-keyboard-open=true]_&]:grow" />
            <div className="mx-auto flex w-full max-w-2xl shrink-0 flex-col gap-2 py-2">
                <h2 className="mb-5 text-center text-[clamp(1.375rem,5vw,2rem)] font-semibold tracking-tight sm:mb-7 [[data-app-keyboard-open=true]_&]:hidden [@media(max-height:480px)]:hidden">
                    {t('newSession.welcome')}
                </h2>
                <FirstMessageComposer busy={busy} shareTransferId={props.shareTransferId}
                    canSend={canSend} sendLabel={sendLabel} onSend={handleSend}>
                    <button type="button" className={pickerClass + ' @max-[20rem]:gap-1 @max-[20rem]:px-1'} disabled={isFormDisabled}
                        aria-label={t('newSession.model') + ': ' + modelLabel} title={modelLabel}
                        {...triggerProps('model', agent === 'codex' ? 'model' : 'settings')}>
                        <AgentFlavorIcon flavor={agent} className="size-4 shrink-0" />
                        <span className="truncate">{modelLabel}</span>
                        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-[var(--app-hint)] @max-[20rem]:hidden" />
                    </button>
                    {agent === 'codex' && <button type="button" className={pickerClass + ' max-w-[32%] shrink-0 text-[var(--app-hint)] @max-[20rem]:px-1'}
                        disabled={isFormDisabled} {...triggerProps('effort')}
                        aria-label={t('newSession.reasoningEffort') + ': ' + effortLabel(modelReasoningEffort)}>
                        <span className="truncate">{effortLabel(modelReasoningEffort)}</span> <ChevronDown aria-hidden className="size-3.5 shrink-0 @max-[20rem]:hidden" />
                    </button>}
                    <button type="button" className="grid size-11 shrink-0 place-items-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] aria-expanded:bg-[var(--app-subtle-bg)]"
                        disabled={isFormDisabled} title={t('newSession.runConfig') + ' · ' + permissionTitle}
                        aria-label={t('newSession.runConfig')} aria-description={permissionTitle} {...triggerProps('settings')}>
                        {permissionMode === 'default' ? <SlidersHorizontal className="size-[18px]" aria-hidden />
                            : <PermissionModeIcon mode={permissionMode} className={permissionMode === 'yolo' || permissionMode === 'bypassPermissions'
                                ? 'size-5 text-orange-500' : 'size-5 text-[var(--app-link)]'} />}
                    </button>
                </FirstMessageComposer>
                <div className="@container flex min-w-0 flex-wrap items-center justify-center gap-x-1 text-[var(--app-hint)] sm:gap-x-2">
                    <button type="button" className={pickerClass + ' max-w-[47%] @[29rem]:max-w-[25%]'} disabled={isFormDisabled}
                        title={trimmedDirectory} aria-label={t('newSession.directory') + ': ' + trimmedDirectory}
                        {...triggerProps('project')}>
                        <Folder aria-hidden className="size-4 shrink-0" />
                        <span className="truncate">{folderName(trimmedDirectory) || t('newSession.project')}</span>
                        <ChevronDown aria-hidden className="size-3.5 shrink-0" />
                    </button>
                    {machineId && selectedMachine?.active && trimmedDirectory && currentDirectoryExists === true &&
                        <ProjectBranch key={JSON.stringify([machineId, trimmedDirectory])}
                            api={props.api} machineId={machineId} cwd={trimmedDirectory} disabled={isFormDisabled} />}
                    <button type="button" className={pickerClass + ' max-w-[47%] @[29rem]:max-w-[25%]'} disabled={isFormDisabled}
                        aria-label={t('newSession.machine') + ': ' + (selectedMachine ? machineName(selectedMachine) : 'Runner')}
                        {...triggerProps('machine')}>
                        <RunnerGlyph compact active={selectedMachine?.active} />
                        <span className="truncate">{selectedMachine ? machineName(selectedMachine) : 'Runner'}</span>
                        <ChevronDown aria-hidden className="size-3.5 shrink-0" />
                    </button>
                </div>
                {sessionType === 'worktree' && <button type="button" disabled={isFormDisabled} {...triggerProps('path')}
                    className="mx-auto flex min-h-11 max-w-full items-center gap-1 text-sm text-[var(--app-link)]">
                    <GitBranch aria-hidden className="size-4 shrink-0" />
                    <span className="truncate">{worktreeName || t('newSession.type.worktree')}</span>
                </button>}
                {status && <div role="alert" className="text-center text-sm [overflow-wrap:anywhere]">
                    <p className={needsDirectoryCreationWarning && !error ? 'text-amber-700 dark:text-amber-400' : 'text-red-600 dark:text-red-400'}>{status}</p>
                    {created && <button type="button" onClick={() => props.onSuccess(created.sessionId)}
                        className="min-h-11 text-[var(--app-link)]">{t('workbench.openSession')}</button>}
                </div>}
            </div>
            <div className="grow [[data-app-keyboard-open=true]_&]:grow-0" />
            {panel && <ToolbarMenu key={panel} anchorRef={anchorRef} width={panelWidths[panel]} maxHeight={400} preferBelow
                align={menu.trigger === 'machine' ? 'right' : 'left'} surface="permission" showArrow
                onClose={() => setMenu(null)}>
                <div ref={contentRef} role="dialog" aria-label={t(panelTitles[panel])}
                    onMouseDown={event => {
                        if (event.target instanceof Element && event.target.closest('button')) event.preventDefault()
                    }}
                    className={panel === 'permission' ? '' : 'space-y-1 p-2'}>
                    {panel === 'model' && <>
                        {codexModelsState.error && <p className="px-3 text-sm text-red-600">{t('newSession.model.loadFailed')}: {codexModelsState.error}</p>}
                        {codexModelsState.isLoading && <p className="px-3 text-sm">{t('misc.loading')}</p>}
                        {codexModelOptions.map(option => <button type="button" key={option.value} className={optionClass}
                            aria-pressed={model === option.value} onClick={() => { setModel(option.value); closePanel() }}>
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{option.label}</span>
                            {model === option.value && <Check className="size-4" aria-hidden />}
                        </button>)}
                    </>}
                    {panel === 'effort' && effortOptions.map(option => <button type="button" key={option.value} className={optionClass}
                        aria-pressed={modelReasoningEffort === option.value} onClick={() => { setModelReasoningEffort(option.value); closePanel() }}>
                        <span className="flex-1">{effortLabel(option.value)}</span>
                        {modelReasoningEffort === option.value && <Check className="size-4" aria-hidden />}
                    </button>)}
                    {panel === 'machine' && props.machines.map(machine => <button type="button" key={machine.id} className={optionClass}
                        aria-pressed={machine.id === machineId} disabled={!machine.active} onClick={() => { changeMachine(machine.id); closePanel() }}>
                        <RunnerGlyph active={machine.active} />
                        <span className="min-w-0 flex-1 truncate">{machineName(machine)}</span>
                        {machine.id === machineId && <Check className="size-4" aria-hidden />}
                    </button>)}
                    {panel === 'project' && <>
                        <button type="button" className={optionClass} onClick={handleChooseFolderClick}>
                            <Folder aria-hidden className="size-4" /> {t('newSession.browse')}
                        </button>
                        <button type="button" className={optionClass} onClick={() => openSubmenu('path')}>
                            <GitBranch aria-hidden className="size-4" /> {t('newSession.editPath')}
                        </button>
                        {Array.from(new Set([trimmedDirectory, ...verifiedPaths])).filter(Boolean).slice(0, 12).map(path =>
                            <button type="button" key={path} className={optionClass} aria-pressed={trimmedDirectory === path}
                                onClick={() => handlePathClick(path)}>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">{folderName(path)}</span>
                                    <span className="block truncate text-xs text-[var(--app-hint)]" dir="rtl"><bdi dir="ltr">{path}</bdi></span>
                                </span>
                                {trimmedDirectory === path && <Check className="size-4" aria-hidden />}
                            </button>)}
                    </>}
                    {panel === 'settings' && <>
                        <AgentSelector
                            compact
                            agent={agent}
                            isDisabled={isFormDisabled}
                            onAgentChange={handleAgentChange}
                        >
                            {agent === 'codex' ? null : agent === 'opencode' ? (
                                <OpencodeModelSelector
                                    cwd={deferredDirectory}
                                    machineId={machineId}
                                    isLoading={opencodeModelsState.isLoading}
                                    error={opencodeModelsState.error}
                                    availableModels={opencodeModelsState.availableModels}
                                    currentModelId={opencodeModelsState.currentModelId}
                                    selectedModel={opencodeSelectedModel}
                                    inline
                                    onModelChange={setOpencodeSelectedModel}
                                    onRetry={opencodeModelsState.refetch}
                                />
                            ) : (
                                agent === 'cursor' ? (
                                    <>
                                        <ModelSelector
                                            agent={agent}
                                            model={cursorPicker.mode === 'dual' ? cursorBaseSelectValue : model}
                                            options={cursorPicker.modelOptions}
                                            isDisabled={cursorModelPickersDisabled}
                                            isLoading={cursorModelsState.isLoading}
                                            error={cursorModelsState.error
                                                ? `${t('newSession.model.loadFailed')}: ${cursorModelsState.error}`
                                                : null}
                                            inline
                                            onModelChange={(value) => {
                                                if (cursorPicker.mode === 'dual') {
                                                    handleCursorBaseChange(value)
                                                    return
                                                }
                                                setModel(value)
                                                setCursorSelectedBase(
                                                    value === 'auto' ? 'auto' : resolveCursorBaseFromWire(value, cursorPicker.catalog)
                                                )
                                            }}
                                        />
                                        {showCursorVariantPicker ? (
                                            <ModelSelector
                                                agent={agent}
                                                model={cursorEffortSelectValue}
                                                label={t('misc.variant')}
                                                options={cursorVariantSelectOptions}
                                                isDisabled={cursorModelPickersDisabled}
                                                isLoading={cursorModelsState.isLoading}
                                                inline
                                                onModelChange={handleCursorEffortChange}
                                            />
                                        ) : null}
                                    </>
                                ) : (
                                    <ModelSelector
                                        agent={agent}
                                        model={model}
                                        isDisabled={isFormDisabled}
                                        inline
                                        onModelChange={setModel}
                                    />
                                )
                            )}
                            <ClaudeEffortSelector
                                agent={agent}
                                effort={effort}
                                isDisabled={isFormDisabled}
                                inline
                                onEffortChange={setEffort}
                            />
                            {agent !== 'codex' && <ReasoningEffortSelector
                                agent={agent}
                                value={modelReasoningEffort}
                                isDisabled={isFormDisabled}
                                inline
                                onChange={setModelReasoningEffort}
                            />}
                            {cursorModelsUnavailable ? (
                                <div className="col-span-2 rounded-2xl border border-[var(--app-border)] bg-[var(--app-subtle-bg)] px-3 py-2 text-xs text-[var(--app-hint)] sm:col-span-3">
                                    {t('newSession.model.cursorUnavailable')}
                                </div>
                            ) : null}
                        </AgentSelector>
                        {runnerSpawnError ? (
                            <div className="rounded-2xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-500/30 dark:bg-red-900/20 dark:text-red-400">
                                Runner last spawn error: {runnerSpawnError}
                            </div>
                        ) : null}
                        {permissions.length > 0 && <button type="button" className={optionClass} onClick={() => openSubmenu('permission')}
                            aria-haspopup="dialog" aria-label={t('misc.permissionMode') + ': ' + permissionTitle}>
                            <PermissionModeIcon mode={permissionMode} className="size-[18px] shrink-0" />
                            <span className="shrink-0">{t('misc.permissionMode')}</span>
                            <span className="min-w-0 flex-1 truncate text-right text-[var(--app-hint)]">{permissionTitle}</span>
                            <ChevronRight aria-hidden className="size-4 shrink-0 text-[var(--app-hint)]" />
                        </button>}
                        <button type="button" className={optionClass} onClick={() => openSubmenu('path')}>
                            <GitBranch aria-hidden className="size-[18px]" /> {t('newSession.editPath')}
                            <ChevronRight aria-hidden className="ml-auto size-4 text-[var(--app-hint)]" />
                        </button>
                    </>}
                    {panel === 'permission' && <PermissionModeChoices options={permissions} value={permissionMode}
                        disabled={isFormDisabled} onSelect={mode => { setPermissionMode(mode); closePanel() }} />}
                    {panel === 'path' && <>
                        <DirectorySection
                            directory={directory}
                            suggestions={suggestions}
                            selectedIndex={selectedIndex}
                            isDisabled={isFormDisabled}
                            recentPaths={recentPaths}
                            sessionType={sessionType}
                            worktreeName={worktreeName}
                            worktreeInputRef={worktreeInputRef}
                            statusMessage={directoryStatusMessage}
                            statusTone={directoryStatusTone}
                            onDirectoryChange={handleDirectoryChange}
                            onDirectoryFocus={handleDirectoryFocus}
                            onDirectoryBlur={handleDirectoryBlur}
                            onDirectoryKeyDown={handleDirectoryKeyDown}
                            onSuggestionSelect={handleSuggestionSelect}
                            onPathClick={handlePathClick}
                            onSessionTypeChange={type => {
                                setSessionType(type)
                                if (menu.trigger === 'path' && type === 'simple') closePanel()
                            }}
                            onWorktreeNameChange={setWorktreeName}
                            onChooseFolder={handleChooseFolderClick}
                        />
                        <button type="button" onClick={closePanel}
                            className="min-h-11 w-full rounded-2xl bg-[var(--app-fg)] font-medium text-[var(--app-bg)]">{t('button.confirm')}</button>
                    </>}
                </div>
            </ToolbarMenu>}
            <DirectoryPickerDrawer
                open={directoryBrowserOpen}
                onOpenChange={setDirectoryBrowserOpen}
                api={props.api}
                machines={props.machines}
                machinesLoading={Boolean(props.isLoading)}
                initialMachineId={machineId ?? undefined}
                onSelect={(selectedMachineId, path) => {
                    changeMachine(selectedMachineId)
                    handlePathClick(path)
                    setSuppressSuggestions(true)
                }}
            />
        </div>
    )
}
