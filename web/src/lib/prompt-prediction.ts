import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useEvolution } from './evolution'
import { requestIntent } from '@hapi/protocol/schemas'
import { closingIntent } from '@hapi/protocol'
import { PredictionSettingsSchema, PredictionDirectionSchema, PredictionIntentSchema, type ClosingIntent, type ClosingPhase, type PredictionSettings, type PredictionMetric, type PredictionPrefetch, type PromptPrediction, type PromptPredictionInput } from '@hapi/protocol/schemas'
import { addClosingSample, recentClosingDays } from '@/lib/closing-prediction'
import type { ApiClient } from '@/api/client'
import { randomId } from '@/lib/randomId'
import { useOptionalAppContext } from '@/lib/app-context'

export type Candidate = PromptPrediction['suggestions'][number]
export type PredictionTurn = {
    references?: PromptPrediction['references']
    rows: Candidate[]
    phase?: ClosingPhase
    source?: PredictionMetric['source']
    learned?: PromptPrediction['learned']
    deployment?: ClosingIntent
}
type History = PredictionSettings['history'][string]
const defaultSettings = PredictionSettingsSchema.parse({})
const changed = 'shapi:prediction-settings'
const memoryVersion = (workspaceId: string, userId: number) =>
    'shapi:prediction-memory-version:' + JSON.stringify([workspaceId, userId])
// Invalidate across tabs on explicit library edits. Never persist a note, ID or draft.
export function invalidatePredictionMemories(workspaceId: string, userId: number) {
    try { localStorage.setItem(memoryVersion(workspaceId, userId), randomId()) } catch { return }
    window.dispatchEvent(new Event(changed))
}
const subscribe = (listener: () => void) => {
    window.addEventListener(changed, listener)
    window.addEventListener('storage', listener)
    return () => {
        window.removeEventListener(changed, listener)
        window.removeEventListener('storage', listener)
    }
}

function stored(key: string) {
    try { return key ? localStorage.getItem(key) : null } catch { return null }
}

function parse(value: string | null) {
    if (!value) return defaultSettings
    try { return PredictionSettingsSchema.parse(JSON.parse(value)) } catch { return defaultSettings }
}

// Keep generated text out of persistent storage, including project handoffs.
type Memory = {
    stopped: Map<string, string>
    turns: Map<string, PredictionTurn>
    hints: Map<string, { source: string; text: string; at: number }>
}
const memories = new Map<string, Memory>()
export function remember<T>(cache: Map<string, T>, key: string, item: T) {
    cache.delete(key)
    cache.set(key, item)
    if (cache.size > 40) cache.delete(cache.keys().next().value!)
}

type Generation = {
    controller: AbortController
    result: Promise<PromptPrediction>
    readers: number
    expires: number
}
export const PAUSE_PREDICTION = Symbol('pause prediction')
const requests = new WeakMap<ApiClient, Map<string, Generation>>()
const opaqueIds = new Map<string, string>()

async function opaqueTurn(key: string) {
    // Native IDs stay on the device. On HTTPS the identifier also survives a reload.
    if (globalThis.crypto?.subtle) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
        return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
    }
    const id = opaqueIds.get(key) ?? randomId()
    remember(opaqueIds, key, id)
    return id
}

// Metrics are independent of optional habit learning. Send an opaque turn
// fingerprint and event type, never the draft, path, reply ID or edits.
const reported = new WeakMap<ApiClient, Map<string, Set<PredictionMetric['event']>>>()
export function predictionMetric(api: ApiClient, workspaceId: string, userId: number, turn: string,
    source: PredictionMetric['source'], event: PredictionMetric['event'], withMemory = false, personalized?: boolean) {
    let turns = reported.get(api)
    if (!turns) reported.set(api, turns = new Map())
    const events = turns.get(turn) ?? new Set<PredictionMetric['event']>()
    if (events.has(event)) return
    events.add(event)
    remember(turns, turn, events)
    void opaqueTurn(turn).then(id => api.predictionMetric({ workspaceId, userId, turn: id, source, event,
        ...(withMemory && { withMemory: true as const }), ...(personalized !== undefined && { personalized }) }))
        .catch(() => events.delete(event))
}

export async function learningProject(project: string) {
    if (!globalThis.crypto?.subtle) return undefined
    return opaqueTurn(project)
}

export async function recordPredictionSignal(api: ApiClient, machineId: string, project: string, text: string,
    edited: boolean, phase?: ClosingPhase, accepted?: boolean) {
    const intent = closingIntent(text) ?? classifyRequest(text)
    if (!intent || text.startsWith('/') || text.startsWith('<')) return
    const id = await learningProject(project)
    if (id) await api.predictionFeedback({ action: 'sample', project: id, machineId, intent, edited, phase, accepted })
}

export async function forgetPredictionSignals(api: ApiClient, project?: string) {
    const id = project ? await learningProject(project) : undefined
    if (project && !id) return
    await api.predictionFeedback({ action: 'forget', project: id })
}

// A dashboard refresh, another composer and a remount may all read the same
// reply. Never use session.updatedAt, component IDs or an entire transcript as
// the identity, and never let one reader abort a request still used elsewhere.
export async function requestPrediction(api: ApiClient, machineId: string, session: string, reply: string,
    input: PromptPredictionInput, signal: AbortSignal): Promise<PromptPrediction> {
    signal.throwIfAborted()
    const key = JSON.stringify([input.workspaceId, input.userId, machineId, session, reply,
        input.mode, input.style, input.rememberProject, input.projectHint, input.learningProject,
        input.useMemories && stored(memoryVersion(input.workspaceId, input.userId)), input.useMemories, input.memoryPath])
    let cache = requests.get(api)
    if (!cache) {
        cache = new Map()
        requests.set(api, cache)
    }
    let job = cache.get(key)
    if (!job || job.expires <= Date.now() || (input.refresh && job.expires !== Infinity)) {
        const controller = new AbortController()
        const run = async () => {
            const opaque = input.managed ? undefined : await opaqueTurn(key)
            controller.signal.throwIfAborted()
            return api.predictPrompt(machineId, { ...input, opaqueTurn: opaque }, controller.signal)
        }
        const entry: Generation = { controller, readers: 0, result: run(), expires: Infinity }
        remember(cache, key, entry)
        void entry.result.then(
            () => { entry.expires = Date.now() + (input.useMemories ? 0 : 60 * 60_000) },
            () => { entry.expires = Date.now() + 60_000 }
        )
        job = entry
    }
    const active = job
    active.readers++
    const leave = () => {
        if (--active.readers || active.expires !== Infinity || signal.reason === PAUSE_PREDICTION) return
        if (cache.get(key) === active) cache.delete(key)
        active.controller.abort()
    }
    signal.addEventListener('abort', leave, { once: true })
    try {
        const result = await active.result
        signal.throwIfAborted()
        return result
    } finally {
        signal.removeEventListener('abort', leave)
        if (!signal.aborted) leave()
    }
}

export function usePredictionPreferences() {
    const app = useOptionalAppContext()
    const userId = app?.user?.id
    const workspaceId = app?.user?.workspaceId
    const key = workspaceId && userId !== undefined
        ? 'shapi:prediction:' + JSON.stringify([app?.baseUrl, workspaceId, userId]) : ''
    const raw = useSyncExternalStore(subscribe, () => stored(key), () => null)
    const policy = useEvolution()
    const learn = policy.enabled
    const nightly = policy.ready ? learn && !!globalThis.crypto?.subtle : undefined
    const settings = useMemo(() => ({ ...parse(raw), learn, nightly }), [raw, learn, nightly])
    const memoryEpoch = useSyncExternalStore(subscribe, () => settings.useMemories && workspaceId && userId !== undefined
        ? stored(memoryVersion(workspaceId, userId)) ?? 'on' : null, () => null)
    useEffect(() => {
        if (!key || !raw) return
        const history = { ...settings.history }
        let expired = false
        for (const [project, stats] of Object.entries(history)) {
            if (!stats.closing) continue
            const closing = recentClosingDays(stats.closing)
            if (closing.length === stats.closing.length) continue
            history[project] = { ...stats, closing: closing.length ? closing : undefined }
            expired = true
        }
        if (!expired || stored(key) !== raw) return
        try { localStorage.setItem(key, JSON.stringify({ ...settings, history })) } catch { return }
        window.dispatchEvent(new Event(changed))
    }, [key, raw, settings])
    const memory = useMemo(() => {
        let value = memories.get(key)
        if (!value) {
            value = { stopped: new Map(), turns: new Map(), hints: new Map() }
            remember(memories, key, value)
        }
        return value
    }, [key])
    const update = useCallback((change: Partial<PredictionSettings> | ((current: PredictionSettings) => Partial<PredictionSettings>)) => {
        if (!key) return
        const before = { ...parse(stored(key)), learn, nightly }
        const patch = typeof change === 'function' ? change(before) : change
        const after = { ...before, ...patch }
        try { localStorage.setItem(key, JSON.stringify(after)) } catch { return }
        if (!after.enabled || !after.projects) memory.hints.clear()
        if (!after.enabled || after.mode !== before.mode || after.style !== before.style ||
            after.learn !== before.learn || after.nightly !== before.nightly || after.projects !== before.projects ||
            after.useMemories !== before.useMemories || typeof change !== 'function' && patch.history) {
            memory.turns.clear()
            if (app?.api) {
                for (const job of requests.get(app.api)?.values() ?? []) job.controller.abort()
                requests.delete(app.api)
            }
        }
        window.dispatchEvent(new Event(changed))
    }, [key, memory, app?.api, learn, nightly])
    return { settings, update, memory, key, userId, workspaceId, policy, memoryEpoch, saved: raw !== null }
}

// Register once at app level, not when the operator opens a particular chat.
// An untouched browser must not revoke another device's explicit opt-in.
export function PredictionPrefetchSync() {
    const api = useOptionalAppContext()?.api
    const { settings, userId, workspaceId, saved, policy } = usePredictionPreferences()
    const direction = policy.rules.find(rule => rule.domain === 'draft' && rule.slot === 'style')?.choice
    const options = useMemo<PredictionPrefetch | null>(() => {
        if (!saved || !workspaceId || userId === undefined) return null
        return {
            userId, workspaceId, enabled: settings.enabled && settings.prefetch,
            useMemories: settings.enabled && settings.useMemories,
            nightly: settings.nightly === undefined ? undefined : settings.enabled && settings.learn && settings.nightly,
            mode: settings.mode, style: settings.style, projects: settings.projects,
            muted: settings.muted.filter(id => id.startsWith('["managed",')),
            ...learnedPreferences(settings, ''),
            ...(direction === 'likely' || direction === 'rigorous' || direction === 'explore' ? { preferred: direction } : {})
        }
    }, [saved, workspaceId, userId, settings, direction])
    useEffect(() => {
        if (!api || !options) return
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const sync = async (attempt = 0) => {
            clearTimeout(timer)
            try {
                await api.configurePredictionPrefetch(options, controller.signal)
            } catch {
                if (!controller.signal.aborted && attempt < 3) {
                    timer = setTimeout(() => void sync(attempt + 1), 2000 * 2 ** attempt)
                }
            }
        }
        const reconnect = () => void sync()
        window.addEventListener('online', reconnect)
        void sync()
        return () => {
            window.removeEventListener('online', reconnect)
            clearTimeout(timer)
            controller.abort()
        }
    }, [api, options])
    return null
}

export function learnedPreferences(settings: PredictionSettings, project: string) {
    if (!settings.learn) return {}
    // Nightly preferences are viewer- and project-specific, not an all-time
    // fallback from other directories. Hub inserts one current intent.
    if (settings.nightly) return {}
    const local = settings.history[project]
    const all = Object.values(settings.history)
    const total = (h: History) => h.likely + h.rigorous + h.explore
    const samples = local && total(local) >= 2 ? [local] : all
    const count = samples.reduce((n, h) => n + total(h), 0)
    const intentScore = (kind: keyof History['intents']) => samples.reduce((n, h) => n + (h.intents[kind] ?? 0), 0)
    const [top, next] = [...PredictionIntentSchema.options].sort((a, b) => intentScore(b) - intentScore(a))
    const habit = intentScore(top) >= 2 && intentScore(top) > intentScore(next) ? top : undefined
    if (!count) return { habit }
    const score = (type: Candidate['type']) => samples.reduce((n, h) => n + h[type], 0)
    const [first, second] = [...PredictionDirectionSchema.options].sort((a, b) => score(b) - score(a))
    return {
        habit,
        preferred: score(first) > score(second) ? first : undefined,
        typicalLength: Math.min(500, Math.max(1, Math.round(samples.reduce((n, h) => n + h.characters, 0) / count)))
    }
}

function classifyRequest(text: string): keyof History['intents'] | undefined {
    const intent = requestIntent(text)
    return intent === 'general' ? undefined : intent
}

function historyWithIntent(settings: PredictionSettings, project: string, text?: string) {
    const stats: History = settings.history[project] ? { ...settings.history[project] }
        : { likely: 0, rigorous: 0, explore: 0, edited: 0, ignored: 0, characters: 0, switched: 0, replaced: 0, intents: {} }
    const intent = text && classifyRequest(text)
    if (intent) stats.intents = { ...stats.intents, [intent]: (stats.intents[intent] ?? 0) + 1 }
    const history = { ...settings.history }
    delete history[project]
    return { stats, history: Object.fromEntries([...Object.entries(history), [project, stats]].slice(-50)) }
}

// A reviewed library item is an intent hint, not an accepted or edited draft.
// No template content is persisted in the prediction preferences.
export function recordTemplateIntent(settings: PredictionSettings, project: string, text: string) {
    if (!settings.enabled || !settings.learn || !classifyRequest(text)) return {}
    return { history: historyWithIntent(settings, project, text).history }
}

export function recordChoice(settings: PredictionSettings, project: string, row: Candidate | null, text?: string, switched = false) {
    if (!settings.enabled || !settings.learn) return {}
    const intent = text && closingIntent(text)
    const { stats, history } = historyWithIntent(settings, project, intent ? undefined : text)
    if (intent) stats.closing = addClosingSample(stats.closing, intent)
    if (!row) stats.replaced++
    else if (text) {
        if (switched) stats.switched++
        stats[row.type]++
        if (text !== row.text) stats.edited++
        stats.characters += text.length
    } else stats.ignored++
    return { history }
}
