import { useAssistantApi, useAssistantState, type ThreadMessage } from '@assistant-ui/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis, Keyboard, Lightbulb, Sparkles, X } from 'lucide-react'
import { closingIntent, localPrediction, predictionExcerpt, predictionProse, predictionTurn } from '@hapi/protocol'
import { skipToken, useQuery } from '@tanstack/react-query'
import type { PipelinePush, PredictionMetric, PromptPredictionInput } from '@hapi/protocol/schemas'
import { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import { pipelineQueryKey } from '@/hooks/queries/useSessionPipelines'
import { closingDraft, closingHabit, closingPhase, closingStep, deploymentHint } from '@/lib/closing-prediction'
import type { SessionDetailSource } from '@/components/session-details/types'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { useTranslation } from '@/lib/use-translation'
import { PAUSE_PREDICTION, learnedPreferences, learningProject, predictionMetric, recordChoice, recordPredictionSignal, remember,
    requestPrediction, usePredictionPreferences, type Candidate, type PredictionTurn } from '@/lib/prompt-prediction'
import type { HappyChatMessageMetadata } from '@/lib/assistant-runtime'
import { ToolbarMenu } from './ComposerButtons'

function visibility(listener: () => void) {
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
}

// assistant-ui can join a tool block and the final answer into one message.
// Only assistant prose tagged by useHappyRuntime is eligible, never sibling tool output.
function chatProse(message: ThreadMessage) {
    if (message.role === 'system') return []
    const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    if (custom?.questionAnswer) return []
    return message.content.flatMap(part => {
        if (part.type !== 'text') return []
        if (message.role === 'user') return [part.text]
        return 'hapiMessageTarget' in part ? [part.text] : []
    })
}

export function predictionContext(messages: readonly ThreadMessage[]) {
    const context: PromptPredictionInput['context'] = []
    let remaining = 8000
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 60) && context.length < 8 && remaining; i--) {
        const message = messages[i]
        if (message.role === 'system') continue
        const prose = chatProse(message).join('\n')
        if (!prose || prose.length > 64000) continue
        const text = predictionExcerpt(predictionProse(prose), Math.min(1200, remaining)).trim()
        if (!text) continue
        context.unshift({ role: message.role, text })
        remaining -= text.length
    }
    return context
}

function latestReply(messages: readonly ThreadMessage[]) {
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 60); i--) {
        const message = messages[i]
        if (message.role === 'user') return null
        if (message.role !== 'assistant') continue
        const answer = message.content.findLast(part => part.type === 'text' && 'hapiMessageTarget' in part)
        if (answer?.type === 'text' && answer.text.trim()) {
            if (message.status?.type === 'running') return null
            const target = (answer as { hapiMessageTarget?: { id?: string } }).hapiMessageTarget
            return { key: target?.id ?? message.id, sourceId: target?.id }
        }
    }
    return messages.length ? null : { key: '', sourceId: undefined }
}

// Data snapshots stay out of model requests. Reuse the regular suggestion controls
// with local next steps when this turn included a data-view part.
function dataTurn(messages: readonly ThreadMessage[]) {
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 60); i--) {
        const msg = messages[i]
        if (msg.role === 'user') break
        if (msg.role !== 'assistant') continue
        for (const part of msg.content) {
            if (part.type === 'text' && 'hapiDataViewId' in part) return part.text
        }
    }
    return null
}

function replyId(messages: readonly ThreadMessage[]) {
    return latestReply(messages)?.key ?? null
}

type Display = PredictionTurn & { key: string; index: number; view?: 'expanded' | 'inline' | 'hidden' }
type Editor = {
    source?: SessionDetailSource
    composerExpanded: boolean
    disabled: boolean
    text: string
    write: (text: string, cursor: number) => void
    focus: () => void
}

export function usePromptPrediction({ source, text, composerExpanded, disabled, write, focus }: Editor) {
    const mobile = useMobileSheet()
    const { t } = useTranslation()
    const assistant = useAssistantApi()
    const { settings, update, memory, key, workspaceId, userId, policy, memoryEpoch } = usePredictionPreferences()
    const { enabled, mode, style, projects, prefetch } = settings
    const { machineId, api, kind, sessionId, path } = source ?? {}
    const session = JSON.stringify([kind, machineId, sessionId])
    const project = JSON.stringify([machineId, path ?? ''])
    const muted = settings.muted.includes(session)
    const nightly = !!(settings.learn && settings.nightly && path)
    const visible = useSyncExternalStore(visibility, () => !document.hidden, () => false)
    const generation = useRef<AbortController | null>(null)
    // Keep memory-backed previews within the mounted chat. Reopening the chat
    // must ask the Hub to check the references again, not reuse an old card.
    const referencedTurn = useRef<string | null>(null)
    useEffect(() => () => {
        if (referencedTurn.current) memory.turns.delete(referencedTurn.current)
        referencedTurn.current = null
    }, [session, memory, memoryEpoch])
    const latestTurn = useMemo(() => predictionTurn(source?.messages ?? []), [source?.messages])
    const stopped = latestTurn.aborted || memory.stopped.get(session) === latestTurn.id
    const stopTurn = useCallback(() => {
        // The stop acknowledgement and idle heartbeat can precede the terminal message.
        remember(memory.stopped, session, latestTurn.id)
        generation.current?.abort()
    }, [memory, session, latestTurn.id])
    const ready = enabled && !muted && !stopped && !disabled && !text && visible && !!machineId && !!key
    const id = useAssistantState(({ thread }) => ready ? replyId(thread.messages) : null)
    const turn = id === null ? null : JSON.stringify([key, project, session, id, mode, style, settings.learn, projects, nightly, memoryEpoch])
    const [display, show] = useState<Display>()
    const [why, explain] = useState(false)
    const [optionsOpen, setOptionsOpen] = useState(false)
    const optionsRef = useRef<HTMLButtonElement>(null)
    const optionsItemsRef = useRef<HTMLDivElement>(null)
    const focusOptions = useRef(false)
    const previewRef = useRef<HTMLSpanElement>(null)
    const [overflow, setOverflow] = useState(false)
    const [failed, setFailed] = useState<string>()
    const [pending, setPending] = useState<string>()
    const [retry, setRetry] = useState<{ key: string }>()
    const attemptedRetry = useRef<typeof retry>(undefined)
    const [composing, compose] = useState(false)
    const editing = useRef<{ session: string; row: Candidate | null; turn?: string; source?: PredictionMetric['source']; withMemory?: boolean; personalized?: boolean; switched: boolean; phase?: PredictionTurn['phase'] } | null>(null)
    const consumed = useRef<string | null>(null)
    const { preferred: local, typicalLength, habit } = useMemo(() => learnedPreferences(settings, project), [settings, project])
    const styleRule = policy?.rules.find(r => r.domain === 'draft')?.choice
    const preferred = styleRule === 'likely' || styleRule === 'rigorous' || styleRule === 'explore' ? styleRule : local
    const eligible = !composing && turn && turn !== consumed.current ? turn : null

    const loadingShown = useRef<string | undefined>(undefined)
    // Changing sessions or withdrawing consent cancels the reader. A transient
    // overlay, focus change or IME pause should rejoin the same request instead.
    useEffect(() => () => generation.current?.abort(), [session, enabled, muted, key, stopped])
    const typing = !!text || composing
    const metric = useCallback((id: string, origin: PredictionTurn['source'], event: PredictionMetric['event'], withMemory = false, personalized?: boolean) => {
        if (api && workspaceId && userId !== undefined && origin) predictionMetric(api, workspaceId, userId, id, origin, event, withMemory, personalized)
    }, [api, workspaceId, userId])
    useEffect(() => {
        if (!enabled || !prefetch || muted || kind !== 'managed' || !sessionId || !api || !workspaceId || userId === undefined) return
        const notify = (state: 'active' | 'typing' | 'away') => {
            void api.predictionActivity({ workspaceId, userId, sessionId, state }).catch(() => {})
        }
        if (typing) {
            notify('typing')
            return
        }
        if (!visible) return
        // Do not wake an idle conversation while the operator is just browsing.
        let entered = false
        const enter = setTimeout(() => {
            entered = true
            notify('active')
        }, 500)
        const heartbeat = setInterval(() => notify('active'), 120_000)
        return () => {
            clearTimeout(enter)
            clearInterval(heartbeat)
            if (entered) notify('away')
        }
    }, [api, workspaceId, userId, sessionId, kind, visible, typing, enabled, prefetch, muted])
    useEffect(() => {
        explain(false)
        setOptionsOpen(false)
        setPending(undefined)
        setFailed(undefined)
        // Retain the selection through typing and IME composition. The turn
        // guard below keeps the preview out of the way until the input clears.
        if (typing) {
            show(previous => previous?.view ? { ...previous, view: undefined } : previous)
            return
        }
        if (!eligible || !machineId || !api || !workspaceId || userId === undefined) {
            show(undefined)
            return
        }
        const cached = memory.turns.get(eligible)
        if (cached) metric(eligible, cached.source, 'cache')
        if (cached && (cached.rows.length || cached.phase)) {
            show(previous => previous?.key === eligible && previous.rows === cached.rows
                ? previous : { key: eligible, ...cached, index: 0 })
            return
        }
        show(undefined)
        if (cached) return
        const controller = new AbortController()
        generation.current = controller
        const { signal } = controller
        const start = setTimeout(async () => {
            if (signal.aborted || document.hidden || assistant.composer().getState().text) return
            const messages = assistant.thread().getState().messages
            const latest = latestReply(messages)
            if (!latest || latest.key !== id) return
            const data = dataTurn(messages)
            if (data) {
                const intent = /error|fail|异常|失败|报错/i.test(data) ? 'failures'
                    : /config|配置|设置/i.test(data) ? 'config'
                    : /趋势|每日|周报|trend|daily/i.test(data) ? 'trend' : 'likely'
                const rows: Candidate[] = (['likely', 'rigorous', 'explore'] as const).map(type => ({
                    type, text: t('dataView.next.' + (type === 'likely' ? intent : type)), reason: t('dataView.title'), tips: []
                }))
                metric(eligible, 'local', 'viewed')
                remember(memory.turns, eligible, { rows, source: 'local' })
                show({ key: eligible, index: 0, rows, source: 'local' })
                return
            }
            const managed = kind === 'managed' && sessionId && ((prefetch && latest.sourceId) || (memoryEpoch && latest.key))
                ? { sessionId, replyId: latest.sourceId ?? latest.key } : undefined
            const hint = projects && path && id === '' && memory.hints.get(project)
            if (hint && Date.now() - hint.at >= 86_400_000) memory.hints.delete(project)
            const projectHint = hint && hint.source !== session ? memory.hints.get(project)?.text : undefined
            const context = predictionContext(messages)
            if (!projectHint && context.at(-1)?.role !== 'assistant') return
            const rule = localPrediction(context)
            if (rule) {
                const item: PredictionTurn = { rows: [closingDraft(rule, undefined, t)], source: 'local' }
                metric(eligible, 'local', 'viewed')
                remember(memory.turns, eligible, item)
                show({ key: eligible, index: 0, ...item })
                return
            }
            const saveTurn = (prediction: PredictionTurn) => {
                const item = prediction.phase === 'verified' ? { ...prediction, deployment: deploymentHint(context) } : prediction
                if (item.references?.length) {
                    if (referencedTurn.current) memory.turns.delete(referencedTurn.current)
                    referencedTurn.current = eligible
                }
                remember(memory.turns, eligible, item)
                if (item.rows.length || item.phase) show({ key: eligible, ...item, index: 0 })
            }
            const rememberProject = projects && !!id
            // ApiClient owns the deadline. Transient interruptions must not
            // permanently mark this reply as dismissed.
            const refresh = retry?.key === eligible && attemptedRetry.current !== retry
            if (refresh) attemptedRetry.current = retry
            // A cache read should not flash the loading placeholder.
            const loading = setTimeout(() => {
                if (signal.aborted || (!refresh && loadingShown.current === eligible)) return
                loadingShown.current = eligible
                setPending(eligible)
            }, 120)
            try {
                const result = await requestPrediction(api, machineId, session, latest.key, {
                    workspaceId, userId, context, managed, projectHint, rememberProject, mode, style, preferred, typicalLength, habit,
                    ...(memoryEpoch && id && { useMemories: true, memoryPath: kind === 'native' ? path : undefined }),
                    learningProject: nightly ? await learningProject(project) : undefined,
                    refresh: refresh ? true : undefined
                }, signal)
                const origin = result.prefetched ? 'prefetch' : 'demand'
                metric(eligible, origin, 'viewed')
                if (result.cached) metric(eligible, origin, 'cache')
                if (signal.aborted || document.hidden || assistant.composer().getState().text
                    || replyId(assistant.thread().getState().messages) !== id) return
                const rows = result.suggestions.filter(row => !closingIntent(row.text))
                if (mode === 'personal' && preferred) rows.sort((a, b) => Number(b.type === preferred) - Number(a.type === preferred))
                const phase = id && path ? closingPhase(context, result.phase) : undefined
                const learned = nightly ? result.learned : undefined
                saveTurn({ rows, phase, learned, source: origin, references: memoryEpoch ? result.references : undefined })
                if (rememberProject && path) {
                    if (result.projectHint) remember(memory.hints, project, { source: session, text: result.projectHint, at: Date.now() })
                    else if (memory.hints.get(project)?.source === session) memory.hints.delete(project)
                }
            } catch {
                metric(eligible, 'demand', 'viewed')
                if (signal.aborted || document.hidden || assistant.composer().getState().text
                    || replyId(assistant.thread().getState().messages) !== id) return
                const phase = id && path ? closingPhase(context) : undefined
                if (phase) saveTurn({ rows: [], phase, source: 'demand' })
                else setFailed(eligible)
            } finally {
                clearTimeout(loading)
                if (!signal.aborted) setPending(undefined)
            }
        }, 500)
        return () => {
            clearTimeout(start)
            controller.abort(PAUSE_PREDICTION)
        }
    }, [eligible, typing, retry, machineId, api, workspaceId, userId, assistant, memory, project, session, path, id, t,
        projects, mode, style, preferred, typicalLength, habit, prefetch, kind, sessionId, nightly, metric, memoryEpoch])

    // Keep the model cache independent of project habits and live Git/CI.
    // Reading the existing pipeline cache must never start a poll or scan.
    const preview = display?.key === eligible ? display : undefined
    const git = useMachineGitBranch(api ?? null, machineId ?? null, path ?? null, !!preview?.phase,
        { staleTime: 5000, refetchInterval: false })
    const { data: pushes } = useQuery<PipelinePush[]>({
        queryKey: pipelineQueryKey(sessionId ?? ''), queryFn: skipToken,
        subscribed: !!preview?.phase && kind === 'managed'
    })
    const habitAtClose = settings.learn && path
        ? nightly ? preview?.learned?.closing : closingHabit(settings.history[project]?.closing) : undefined
    const resolvingGit = preview?.phase && git.fetching && !git.tracking
    const step = preview?.phase && !resolvingGit
        ? closingStep(preview.phase, git, kind === 'managed' ? pushes ?? [] : [], habitAtClose ?? preview.deployment)
        : undefined
    // Git/CI adds a live draft only for rendering. Keep the original model rows
    // in display state so cycling or expanding can't prepend the draft again.
    const draft = step && closingDraft(step, habitAtClose, t)
    const modelRows = preview?.rows ?? []
    const candidates = draft
        ? [draft, ...modelRows.filter(item => item.text.trim() !== draft.text)].slice(0, 3)
        : modelRows
    // A deployed turn can have no usable model rows. Only extend the live
    // list, never the cached rows or a list with real alternatives.
    if (step === 'verifyDeploy' && draft && candidates.length === 1) {
        candidates.push(
            { ...draft, type: 'rigorous', text: t('prediction.close.deployLogs') },
            { ...draft, type: 'explore', text: t('prediction.close.rollbackPlan') }
        )
    }
    const count = candidates.length
    const available = !resolvingGit && preview && count
        ? { ...preview, index: Math.min(preview.index, count - 1) } : undefined
    const hidden = available?.view === 'hidden'
    const current = hidden ? undefined : available
    const row = current && candidates[current.index]
    // Follow the composer unless the user explicitly opened or collapsed this card.
    const expanded = current?.view ? current.view === 'expanded' : composerExpanded
    const rowText = row?.text
    const references = row && modelRows.includes(row) ? current?.references : undefined
    const personalized = row && modelRows.includes(row)
        ? !!(references?.length || current?.learned?.habit || preferred || habit || typicalLength)
        : !!(draft && habitAtClose)
    useEffect(() => {
        if (rowText && current && visible) metric(current.key, current.source, 'shown', !!references?.length, personalized)
    }, [rowText, current?.key, current?.source, visible, metric, references, personalized])
    // Keep an explicit switch expanded. Only a viewport change or a replaced
    // live Git/CI draft should reset the desktop preview for this turn.
    useLayoutEffect(() => {
        if (mobile) return
        show(previous => previous?.view === 'expanded' ? { ...previous, view: undefined } : previous)
    }, [mobile, draft?.text])

    useEffect(() => {
        if (optionsOpen && rowText && focusOptions.current) {
            optionsItemsRef.current?.querySelector('button')?.focus()
        }
    }, [optionsOpen, rowText])
    useLayoutEffect(() => {
        const element = previewRef.current
        if (!element) return
        const measure = () => setOverflow(element.scrollWidth > element.clientWidth)
        measure()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [rowText, expanded])
    const long = overflow || !!rowText?.includes('\n')
    const expand = () => current && show({ ...current, view: 'expanded' })
    const collapse = () => current && show({ ...current, view: composerExpanded ? 'inline' : undefined })
    const hide = () => current && show({ ...current, view: 'hidden' })
    const cycle = (step: number) => {
        if (!current || count < 2) return
        show({ ...current, index: (current.index + step + count) % count })
    }
    const consume = (target = turn) => {
        generation.current?.abort()
        if (target) {
            consumed.current = target
            if (referencedTurn.current === target) referencedTurn.current = null
            remember(memory.turns, target, { rows: [] })
        }
        show(undefined)
        explain(false)
        setOptionsOpen(false)
    }
    const dismiss = () => {
        if (row) metric(current.key, current.source, 'ignored', !!references?.length)
        if (row && settings.learn) {
            policy?.vote({ domain: 'draft', slot: 'style', choice: row.type, positive: false })
            update(s => recordChoice(s, project, row))
        }
        consume()
    }
    const learnSignal = (value: string, edited: boolean, accepted: boolean, phase?: PredictionTurn['phase']) => {
        if (!nightly || !enabled || muted || !machineId || !api) return
        void recordPredictionSignal(api, machineId, project, value, edited, phase, accepted).catch(() => {})
    }
    const takeSuggestion = () => {
        const composer = assistant.composer().getState()
        const thread = assistant.thread().getState()
        if (!row || !turn || consumed.current === turn || document.hidden || composer.text || composer.attachments.length
            || thread.isRunning || thread.isDisabled || replyId(thread.messages) !== id) return
        editing.current = { session, row, turn, source: current.source, switched: current.index > 0, phase: current.phase, withMemory: !!references?.length, personalized }
        return row.text
    }
    const accept = () => {
        const suggestion = takeSuggestion()
        if (suggestion) write(suggestion, suggestion.length)
    }
    const onKey = (event: KeyboardEvent) => {
        if (!row || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false
        if (event.key === 'Tab') accept()
        else if (event.key === 'Escape') {
            if (optionsOpen) setOptionsOpen(false)
            else if (expanded) collapse()
            else hide()
        } else return false
        event.preventDefault()
        return true
    }
    const start = useRef<{ id: number; x: number; y: number } | null>(null)
    const swiped = useRef(false)
    const previewEvents = (tap: () => void) => ({
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
            swiped.current = false
            start.current = event.pointerType === 'touch' || event.pointerType === 'pen'
                ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null
        },
        onPointerCancel: () => { start.current = null },
        onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
            const point = start.current
            start.current = null
            if (!point || point.id !== event.pointerId) return
            const dx = event.clientX - point.x
            if (Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(event.clientY - point.y) * 1.3) return
            swiped.current = true
            cycle(dx < 0 ? 1 : -1)
        },
        onClick: (event: MouseEvent<HTMLButtonElement>) => {
            if (!swiped.current || event.detail === 0) tap()
            swiped.current = false
        }
    })
    const typeInstead = () => {
        setOptionsOpen(false)
        hide()
        focus()
    }
    const actionClass = 'pointer-events-auto flex size-[42px] shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)]'
    const arrowClass = actionClass + ' disabled:opacity-40 disabled:hover:bg-transparent'
    const suggestionActions = (compact: boolean) => (
        <div className={`flex shrink-0 items-center${compact ? '' : ' ml-auto'}`}>
            {!compact && current && (
                <div role="group" aria-label={t('prediction.switch')} className="relative flex items-center">
                    <button type="button" disabled={count < 2} className={arrowClass + ' pr-2'} aria-label={t('prediction.previous')}
                        title={t('prediction.previous')} onMouseDown={event => event.preventDefault()}
                        onClick={() => { setOptionsOpen(false); cycle(-1) }}>
                        <ChevronLeft size={17} aria-hidden="true" />
                    </button>
                    <span aria-live="polite" aria-atomic="true"
                        className="pointer-events-none absolute inset-x-0 text-center text-[13px] font-medium tabular-nums text-[var(--app-hint)]">
                        {current.index + 1}/{count}
                    </span>
                    <button type="button" disabled={count < 2} className={arrowClass + ' pl-2'} aria-label={t('prediction.next')}
                        title={t('prediction.next')} onMouseDown={event => event.preventDefault()}
                        onClick={() => { setOptionsOpen(false); cycle(1) }}>
                        <ChevronRight size={17} aria-hidden="true" />
                    </button>
                </div>
            )}
            <button type="button" ref={optionsRef} aria-expanded={optionsOpen} aria-label={t('prediction.options')}
                title={t('prediction.options')} className={actionClass}
                onMouseDown={event => event.preventDefault()}
                onClick={event => {
                    focusOptions.current = event.detail === 0
                    setOptionsOpen(!optionsOpen)
                }}>
                {compact ? <Sparkles size={16} className="text-[var(--app-link)]" /> : <Ellipsis size={18} />}
            </button>
        </div>
    )
    const inline = current && row && !expanded ? (compact: boolean) => (
        <>
            <button type="button" aria-expanded={long ? false : undefined}
                aria-label={long ? t('prediction.expand') : undefined} aria-description={long ? row.text : undefined}
                title={t(long ? 'prediction.expand' : 'prediction.edit')}
                className="pointer-events-auto flex h-full min-w-0 touch-pan-y select-none items-center gap-1.5 text-left text-[var(--app-hint)]"
                {...previewEvents(long ? expand : accept)}>
                {!compact && <Sparkles size={16} className="shrink-0 text-[var(--app-link)]" />}
                <span ref={previewRef} className="min-w-0 truncate">{row.text}</span>
            </button>
            {suggestionActions(compact)}
        </>
    ) : null
    const control = current && row && expanded ? (
        <div className="mx-3 my-2 rounded-2xl bg-[var(--app-subtle-bg)] px-3 pb-2.5 text-[var(--app-hint)]">
            <div className="flex items-center gap-1">
                <Sparkles size={16} className="mr-auto text-[var(--app-link)]" />
                {suggestionActions(false)}
                <button type="button" aria-label={t('prediction.collapse')}
                    className="inline-flex size-[42px] items-center justify-center rounded-full hover:bg-[var(--app-subtle-bg)]"
                    onClick={collapse}>
                    <ChevronDown size={18} />
                </button>
            </div>
            <button key={row.text} type="button"
                className="block max-h-28 w-full touch-pan-y overflow-y-auto overscroll-contain whitespace-pre-wrap text-left text-base leading-snug text-[var(--app-fg)] [overflow-wrap:anywhere]"
                title={t('prediction.edit')} {...previewEvents(accept)}>{row.text}</button>
        </div>
    ) : null
    const options = row && optionsOpen ? (
        <ToolbarMenu anchorRef={optionsRef} align="right" onClose={() => setOptionsOpen(false)}>
            <div ref={optionsItemsRef} className="py-1" onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.stopPropagation()
                    setOptionsOpen(false)
                    optionsRef.current?.focus()
                }
            }}>
                {[
                    { key: 'prediction.previous', icon: ChevronLeft, run: count > 1 ? () => cycle(-1) : undefined },
                    { key: 'prediction.next', icon: ChevronRight, run: count > 1 ? () => cycle(1) : undefined },
                    { key: 'prediction.why', icon: Lightbulb, run: () => explain(true) },
                    { key: 'prediction.override', icon: Keyboard, run: typeInstead },
                    { key: 'prediction.dismiss', icon: X, run: dismiss }
                ].flatMap(({ key, icon: Icon, run }) => !run ? [] : (
                    <button key={key} type="button"
                        className="flex min-h-[42px] w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--app-subtle-bg)]"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => {
                            if (optionsItemsRef.current?.contains(document.activeElement)) optionsRef.current?.focus()
                            setOptionsOpen(false)
                            run()
                        }}>
                        <Icon size={17} aria-hidden="true" />{t(key)}
                    </button>
                ))}
            </div>
        </ToolbarMenu>
    ) : null
    const dialog = row && why ? (
        <BottomDrawer open desktopDialog desktopClassName="max-w-md" title={t('prediction.why')} onOpenChange={explain}>
            <div className="space-y-3 px-4 pb-5 text-sm">
                <p>{row.reason}</p>
                {!!references?.length && <section className="space-y-2 rounded-xl bg-[var(--app-subtle-bg)] p-3">
                    <h3 className="font-medium">{t('prediction.references')}</h3>
                    {references.map((ref, i) => <p key={i} className="[overflow-wrap:anywhere]">
                        <span className="mr-2 text-xs font-medium text-[var(--app-link)]">{t('growth.scope.' + ref.scope)}</span>
                        {ref.text}
                    </p>)}
                </section>}
                {row.tips.length > 0 && <ul className="list-disc space-y-2 pl-5">{row.tips.map((tip, i) => <li key={i}>{tip}</li>)}</ul>}
            </div>
        </BottomDrawer>
    ) : null
    return {
        control, inline, options, dialog, onKey, mobile, stopTurn, failed: !!eligible && failed === eligible, loading: !!eligible && pending === eligible,
        takeForSend: row ? takeSuggestion : undefined,
        restore: hidden ? () => show({ ...available, view: undefined }) : undefined,
        menu: source && enabled ? {
            muted, toggle: () => update({ muted: muted ? settings.muted.filter(s => s !== session) : [...settings.muted, session] }),
            retry: turn && (id || failed === turn) && !available && !pending ? () => {
                memory.turns.delete(turn)
                consumed.current = null
                setRetry({ key: turn })
            } : undefined
        } : undefined,
        onComposition: compose,
        onChange: (value: string) => {
            if (value && turn) {
                if (settings.learn && row) editing.current = { session, row: null, switched: false, phase: current.phase }
                if (display?.key !== turn) consume()
            }
            if (!value) editing.current = null
        },
        recordSend: (value = text) => {
            const sent = value.trim()
            if (display && sent) consume(display.key)
            const draft = editing.current
            editing.current = null
            if (!enabled || muted || !sent || !machineId) return
            if (draft?.session === session && draft.row && draft.turn) {
                metric(draft.turn, draft.source, draft.row.text === sent ? 'sent' : 'edited', draft.withMemory, draft.personalized)
            }
            if (!settings.learn) return
            const original = draft?.session === session ? draft : null
            if (original?.row && original.row.text.trim() === sent) {
                policy?.vote({ domain: 'draft', slot: 'style', choice: original.row.type, positive: true })
            }
            learnSignal(sent, !!original && original.row?.text !== sent, !!original, original?.phase)
            if (draft?.session === session) update(s => recordChoice(s, project, draft.row, sent, draft.switched))
            else if (path && closingIntent(sent)) update(s => recordChoice(s, project, null, sent))
        }
    }
}
