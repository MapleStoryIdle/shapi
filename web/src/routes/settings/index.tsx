import { StatusLabel } from '@/components/ui/StatusLabel'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { PluginHeader, pluginContent, pluginSurface } from '@/components/PluginLayout'
import { BriefSettings } from '@/components/workbench/BriefSettings'
import { WechatBotSettings } from '@/components/settings/WechatBotSettings'
import { PredictionSettingsRows } from '@/components/settings/PredictionSettingsRows'
import { TextApiSettings } from '@/components/settings/TextApiSettings'
import { CommandTimeoutSettings } from './CommandTimeoutSettings'
import { useState, useRef, useEffect, useId, type ReactNode } from 'react'
import {
    Monitor as MonitorIconNode,
    Moon as MoonIconNode,
    Sun as SunIconNode,
} from 'lucide'
import { ChevronRight, RefreshCw, Search, X } from 'lucide-react'
import { anyMatch, searchSettings } from './search'
import { DingTalkBotSettings } from '@/components/settings/DingTalkBotSettings'
import { useTranslation, type Locale } from '@/lib/use-translation'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { usePwaUpdateContext } from '@/lib/pwa-update-context'
import { getElevenLabsSupportedLanguages, getLanguageDisplayName, type Language } from '@/lib/languages'
import { VOICES, getFallbackVoices } from '@/lib/voices'
import { useAppContext } from '@/lib/app-context'
import { fetchVoiceBackend, fetchVoices, type VoiceInfo } from '@/api/voice'
import {
    getStaticVoiceOptions,
    readStoredVoiceSelection,
    resolveSelectedVoiceBackend,
    writeStoredVoiceBackendPreference,
    writeStoredVoiceSelection,
} from '@/lib/voicePickerPreferences'
import { VOICE_BACKEND_LABELS } from '@hapi/protocol/voicePickerCatalog'
import type { VoiceBackendType } from '@hapi/protocol/voice'
import { getFontScaleOptions, useFontScale, type FontScale } from '@/hooks/useFontScale'
import { getComposerEnterBehaviorOptions, useComposerEnterBehavior, type ComposerEnterBehavior } from '@/hooks/useComposerEnterBehavior'
import { setCodexFollowUpMode, useCodexFollowUpMode } from '@/hooks/useCodexFollowUpMode'
import { getSessionListStatusModeOptions, useSessionListStatusMode, type SessionListStatusMode } from '@/hooks/useSessionListStatusMode'
import { useShowActiveSessionsOnly } from '@/hooks/useShowActiveSessionsOnly'
import { SESSION_DISPLAY_DAY_OPTIONS, useSessionDisplayRange } from '@/hooks/useSessionDisplayRange'
import {
    MAX_KANBAN_RECENT_MINUTES,
    MIN_KANBAN_RECENT_MINUTES,
    normalizeKanbanRecentMinutes,
    useKanbanRecentPreferences,
} from '@/hooks/useKanbanRecentPreferences'
import {
    MAX_SESSION_PREVIEW_LIMIT,
    MIN_SESSION_PREVIEW_LIMIT,
    normalizeSessionPreviewLimit,
    useSessionPreviewLimit,
} from '@/hooks/useSessionPreviewLimit'
import { useAppearance, getAppearanceOptions, type AppearancePreference } from '@/hooks/useTheme'
import { MotionIcon, toMotionIcon } from '@/components/MotionIcon'
import { PROTOCOL_VERSION } from '@hapi/protocol'
import { VoiceRespondsControls, VoiceSoundsControls, VoicePersonaControls, VoiceDiagnosticsControls } from '@/components/settings/VoiceAdvancedControls'
import { SessionHistoryCleanup } from '@/components/settings/SessionHistoryCleanup'
import { ComposerToolSettings } from '@/components/settings/ComposerToolSettings'
import { SessionListFontSize } from '@/components/settings/SessionListFontSize'
import { SessionShortcutSettings } from '@/components/SessionShortcuts'

const locales: { value: Locale; nativeLabel: string }[] = [
    { value: 'en', nativeLabel: 'English' },
    { value: 'zh-CN', nativeLabel: '简体中文' },
]

const voiceLanguages = getElevenLabsSupportedLanguages()

const settingsSurface = 'min-w-0 rounded-[var(--app-radius-panel)] border border-[var(--app-border)] bg-[var(--app-bg)]'
const pickerRow = 'flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left transition-colors hover:bg-[var(--app-subtle-bg)]'
const pickerValue = 'flex min-w-0 items-center gap-1.5 text-end text-sm text-[var(--app-hint)] [&>svg]:shrink-0'

function SettingsGroup({ title, children, matches }: { title: string; children: ReactNode; matches: Record<string, boolean> }) {
    const id = useId()
    return (
        <section aria-labelledby={id} hidden={!anyMatch(matches)}>
            <h2 id={id} className="mb-2 px-1 text-sm font-semibold text-[var(--app-hint)]">{title}</h2>
            <div className={`${settingsSurface} divide-y divide-[var(--app-border)]`}>{children}</div>
        </section>
    )
}

function CodexFollowUpSettings() {
    const { t } = useTranslation()
    const mode = useCodexFollowUpMode()
    const id = useId()
    const modes = ['queue', 'steer'] as const

    return (
        <div role="radiogroup" aria-labelledby={id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2">
            <span id={id}>{t('settings.chat.codexFollowUpMode')}</span>
            <div className="grid min-w-0 grow basis-56 grid-cols-2 gap-1 rounded-xl bg-[var(--app-subtle-bg)] p-1">
                {modes.map(option => (
                    <label key={option} className="relative">
                        <input
                            type="radio"
                            name={id}
                            value={option}
                            checked={mode === option}
                            onChange={() => setCodexFollowUpMode(option)}
                            className="peer sr-only"
                        />
                        <span className="flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-2 py-1 text-center text-sm leading-snug text-[var(--app-hint)] transition-colors hover:text-[var(--app-fg)] peer-checked:bg-[var(--app-bg)] peer-checked:font-medium peer-checked:text-[var(--app-fg)] peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--app-link)]">
                            {t(option === 'queue' ? 'composer.queue' : 'composer.steer')}
                        </span>
                    </label>
                ))}
            </div>
        </div>
    )
}

function SettingsToggleRow({ title, checked, onChange }: { title: string; checked: boolean; onChange: (checked: boolean) => void }) {
    return (
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-4 py-2 hover:bg-[var(--app-subtle-bg)]">
            <span>{title}</span>
            <span className="relative flex h-5 w-9 shrink-0 items-center">
                <input type="checkbox" checked={checked} onChange={event => onChange(event.currentTarget.checked)} className="peer sr-only" />
                <span className="absolute inset-0 rounded-full bg-[var(--app-border)] peer-checked:bg-[var(--app-accent)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--app-link)] peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[var(--app-bg)]" />
                <span className="absolute left-0.5 size-4 rounded-full bg-[var(--app-bg)] transition-transform peer-checked:translate-x-4" />
            </span>
        </label>
    )
}

function BackIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
        >
            <polyline points="15 18 9 12 15 6" />
        </svg>
    )
}

function CheckIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
        >
            <polyline points="20 6 9 17 4 12" />
        </svg>
    )
}

function ChevronDownIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
        >
            <polyline points="6 9 12 15 18 9" />
        </svg>
    )
}

function PlayIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="currentColor"
            className={props.className}
        >
            <polygon points="5 3 19 12 5 21 5 3" />
        </svg>
    )
}

function StopIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="currentColor"
            className={props.className}
        >
            <rect x="3" y="3" width="18" height="18" rx="2" />
        </svg>
    )
}

function MinusIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
        >
            <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
    )
}

function PlusIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
        >
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
    )
}

function SessionPreviewLimitControl(props: {
    label: string
    value: number
    onChange: (value: number) => void
    decreaseLabel: string
    increaseLabel: string
}) {
    const [draft, setDraft] = useState(String(props.value))

    useEffect(() => {
        setDraft(String(props.value))
    }, [props.value])

    const commitDraft = () => {
        const parsed = draft.trim() === '' ? props.value : Number(draft)
        const next = normalizeSessionPreviewLimit(parsed)
        props.onChange(next)
        setDraft(String(next))
    }

    const step = (delta: number) => {
        const next = normalizeSessionPreviewLimit(props.value + delta)
        props.onChange(next)
        setDraft(String(next))
    }

    return (
        <div className="flex w-full items-center justify-between gap-3 px-4 py-2">
            <label htmlFor="session-preview-limit" className="text-[var(--app-fg)]">
                {props.label}
            </label>
            <div className="flex min-h-11 shrink-0 items-center rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)]">
                <button
                    type="button"
                    onClick={() => step(-1)}
                    disabled={props.value <= MIN_SESSION_PREVIEW_LIMIT}
                    aria-label={props.decreaseLabel}
                    title={props.decreaseLabel}
                    className="flex size-11 items-center justify-center rounded-l-lg text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                    <MinusIcon className="h-3.5 w-3.5" />
                </button>
                <input
                    id="session-preview-limit"
                    type="number"
                    inputMode="numeric"
                    min={MIN_SESSION_PREVIEW_LIMIT}
                    max={MAX_SESSION_PREVIEW_LIMIT}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.preventDefault()
                            commitDraft()
                            event.currentTarget.blur()
                        }
                        if (event.key === 'Escape') {
                            event.preventDefault()
                            setDraft(String(props.value))
                            event.currentTarget.blur()
                        }
                    }}
                    className="min-h-11 w-12 border-x border-[var(--app-border)] bg-transparent text-center text-sm font-medium tabular-nums text-[var(--app-fg)] outline-none focus:bg-[var(--app-subtle-bg)]"
                />
                <button
                    type="button"
                    onClick={() => step(1)}
                    disabled={props.value >= MAX_SESSION_PREVIEW_LIMIT}
                    aria-label={props.increaseLabel}
                    title={props.increaseLabel}
                    className="flex size-11 items-center justify-center rounded-r-lg text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                    <PlusIcon className="h-3.5 w-3.5" />
                </button>
            </div>
        </div>
    )
}

function KanbanRecentMinutesControl(props: {
    value: number
    onChange: (value: number) => void
    label: string
    unit: string
}) {
    const [draft, setDraft] = useState(String(props.value))

    useEffect(() => setDraft(String(props.value)), [props.value])

    const commitDraft = () => {
        const parsed = draft.trim() === '' ? props.value : Number(draft)
        const next = normalizeKanbanRecentMinutes(parsed)
        props.onChange(next)
        setDraft(String(next))
    }

    return (
        <div className="flex items-center justify-between gap-3 px-4 py-2">
            <label htmlFor="kanban-recent-minutes" className="flex min-w-0 flex-col">
                <span className="text-[var(--app-fg)]">{props.label}</span>
            </label>
            <span className="flex min-h-11 shrink-0 items-center rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] focus-within:ring-2 focus-within:ring-[var(--app-link)]">
                <input
                    id="kanban-recent-minutes"
                    type="number"
                    inputMode="numeric"
                    min={MIN_KANBAN_RECENT_MINUTES}
                    max={MAX_KANBAN_RECENT_MINUTES}
                    aria-label={props.label}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.preventDefault()
                            commitDraft()
                            event.currentTarget.blur()
                        }
                        if (event.key === 'Escape') {
                            event.preventDefault()
                            setDraft(String(props.value))
                            event.currentTarget.blur()
                        }
                    }}
                    className="min-h-11 w-16 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-[var(--app-fg)] outline-none"
                />
                <span className="pr-2 text-xs text-[var(--app-hint)]">{props.unit}</span>
            </span>
        </div>
    )
}

export function SettingsPageContent(props: { mode?: 'settings' | 'voice'; pluginControl?: ReactNode; onBack?: () => void; search?: string; panel?: 'library' | 'prediction' } = {}) {
    const { t, locale, setLocale } = useTranslation()
    const { api } = useAppContext()
    const { forceReload } = usePwaUpdateContext()
    const defaultGoBack = useAppGoBack()
    const navigate = useNavigate()
    const goBack = props.onBack ?? defaultGoBack
    const isVoicePlugin = props.mode === 'voice'
    const [search, setSearch] = useState(props.search ?? '')
    const scrollArea = useRef<HTMLDivElement>(null)
    const searchInput = useRef<HTMLInputElement>(null)
    const show = searchSettings(search, t)
    const hasLeftColumn = anyMatch(show.chat, show.sessions, show.devices, show.security)
    const hasRightColumn = anyMatch(show.display, show.about) || Boolean(api && anyMatch(show.assistant, show.services))
    function filterSettings(value: string) {
        setSearch(value)
        if (scrollArea.current) scrollArea.current.scrollTop = 0
    }
    const [isOpen, setIsOpen] = useState(false)
    const [isAppearanceOpen, setIsAppearanceOpen] = useState(false)
    const [isFontOpen, setIsFontOpen] = useState(false)
    const [isChatOpen, setIsChatOpen] = useState(false)
    const [isSessionListStatusOpen, setIsSessionListStatusOpen] = useState(false)
    const [isAdvancedOpen, setIsAdvancedOpen] = useState(false)
    const [isVoiceOpen, setIsVoiceOpen] = useState(false)
    const [isVoiceBackendOpen, setIsVoiceBackendOpen] = useState(false)
    const [isVoicePickerOpen, setIsVoicePickerOpen] = useState(false)
    const containerRef = useRef<HTMLDivElement>(null)
    const appearanceContainerRef = useRef<HTMLDivElement>(null)
    const fontContainerRef = useRef<HTMLDivElement>(null)
    const chatContainerRef = useRef<HTMLDivElement>(null)
    const sessionListStatusContainerRef = useRef<HTMLDivElement>(null)
    const voiceContainerRef = useRef<HTMLDivElement>(null)
    const voiceBackendPickerRef = useRef<HTMLDivElement>(null)
    const voicePickerContainerRef = useRef<HTMLDivElement>(null)
    const { fontScale, setFontScale } = useFontScale()
    const { sessionPreviewLimit, setSessionPreviewLimit } = useSessionPreviewLimit()
    const { sessionDisplayDays, setSessionDisplayDays } = useSessionDisplayRange()
    const { composerEnterBehavior, setComposerEnterBehavior } = useComposerEnterBehavior()
    const { sessionListStatusMode, setSessionListStatusMode } = useSessionListStatusMode()
    const { showActiveSessionsOnly, setShowActiveSessionsOnly } = useShowActiveSessionsOnly()
    const {
        recentMinutes: kanbanRecentMinutes,
        autoRemoveOnOpen: kanbanRecentAutoRemove,
        setRecentMinutes: setKanbanRecentMinutes,
        setAutoRemoveOnOpen: setKanbanRecentAutoRemove,
    } = useKanbanRecentPreferences()
    const { appearance, setAppearance } = useAppearance()

    // Voice language state - read from localStorage
    const [voiceLanguage, setVoiceLanguage] = useState<string | null>(() => {
        return localStorage.getItem('hapi-voice-lang')
    })

    const [backendFallback, setBackendFallback] = useState(false)
    const [backendAttempt, retryBackend] = useState(0)
    const [configuredVoiceBackends, setConfiguredVoiceBackends] = useState<VoiceBackendType[]>([])
    const [voiceBackend, setVoiceBackend] = useState<VoiceBackendType | null>(null)

    // Per-backend voice selection (localStorage keys differ by backend)
    const [voiceId, setVoiceId] = useState<string | null>(null)

    // Dynamic voice list fetched from hub (ElevenLabs only)
    const [dynamicVoices, setDynamicVoices] = useState<VoiceInfo[] | null>(null)
    const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null)
    const currentAudioRef = useRef<HTMLAudioElement | null>(null)

    // Voice opening mode — "brief" = proactive summary on connect, "greet" = greeting + wait
    const [voiceOpening, setVoiceOpening] = useState<'greet' | 'brief'>(() => {
        return localStorage.getItem('hapi-voice-proactive') === 'true' ? 'brief' : 'greet'
    })

    const handleVoiceOpeningChange = (value: 'greet' | 'brief') => {
        setVoiceOpening(value)
        if (value === 'brief') {
            localStorage.setItem('hapi-voice-proactive', 'true')
        } else {
            localStorage.removeItem('hapi-voice-proactive')
        }
    }

    const fontScaleOptions = getFontScaleOptions()
    const composerEnterBehaviorOptions = getComposerEnterBehaviorOptions()
    const sessionListStatusModeOptions = getSessionListStatusModeOptions()
    const appearanceOptions = getAppearanceOptions()
    const currentLocale = locales.find((loc) => loc.value === locale)
    const currentAppearanceLabel = appearanceOptions.find((opt) => opt.value === appearance)?.labelKey ?? 'settings.display.appearance.system'
    const appearanceIcon = appearance === 'system'
        ? MonitorIconNode
        : appearance === 'light'
            ? SunIconNode
            : MoonIconNode
    const appearanceIconState = appearance === 'system'
        ? 'monitor'
        : appearance === 'light'
            ? 'sun'
            : 'moon'
    const currentFontScaleLabel = fontScaleOptions.find((opt) => opt.value === fontScale)?.label ?? '100%'
    const currentComposerEnterBehaviorLabel = composerEnterBehaviorOptions.find((opt) => opt.value === composerEnterBehavior)?.labelKey ?? 'settings.chat.enterBehavior.send'
    const currentSessionListStatusModeLabel = sessionListStatusModeOptions.find((opt) => opt.value === sessionListStatusMode)?.labelKey ?? 'settings.display.sessionListStatus.standard'
    const currentVoiceLanguage = voiceLanguages.find((lang) => lang.code === voiceLanguage)

    const staticVoiceOptions = voiceBackend ? getStaticVoiceOptions(voiceBackend) : []

    // Voice list: ElevenLabs dynamic + fallback, or static catalog for Gemini/Qwen
    const fallbackVoices = getFallbackVoices(locale)
    const voiceOptions: VoiceInfo[] = voiceBackend === 'elevenlabs'
        ? (dynamicVoices && dynamicVoices.length > 0
            ? dynamicVoices
            : fallbackVoices.map(v => ({ id: v.id, name: v.name, previewUrl: '', category: 'premade' })))
        : voiceBackend === 'gemini-live' || voiceBackend === 'qwen-realtime'
        ? staticVoiceOptions.map(v => ({
            id: v.id,
            name: v.label,
            description: v.description,
            previewUrl: '',
            category: 'premade'
        }))
        : fallbackVoices.map(v => ({ id: v.id, name: v.name, previewUrl: '', category: 'premade' }))

    const currentVoiceName = voiceId
        ? (voiceOptions.find(v => v.id === voiceId)?.name
            ?? staticVoiceOptions.find(v => v.id === voiceId)?.label
            ?? fallbackVoices.find(v => v.id === voiceId)?.name
            ?? voiceId)
        : null
    const staticVoiceCatalog = voiceBackend === 'gemini-live' || voiceBackend === 'qwen-realtime'

    const voicePreviewEnabled = voiceBackend === 'elevenlabs'
    const showVoiceBackendChooser = configuredVoiceBackends.length > 1
    const currentVoiceBackendLabel = voiceBackend ? VOICE_BACKEND_LABELS[voiceBackend] : null

    const handleLocaleChange = (newLocale: Locale) => {
        setLocale(newLocale)
        setIsOpen(false)
    }

    const handleAppearanceChange = (pref: AppearancePreference) => {
        setAppearance(pref)
        setIsAppearanceOpen(false)
    }

    const handleFontScaleChange = (newScale: FontScale) => {
        setFontScale(newScale)
        setIsFontOpen(false)
    }

    const handleComposerEnterBehaviorChange = (newBehavior: ComposerEnterBehavior) => {
        setComposerEnterBehavior(newBehavior)
        setIsChatOpen(false)
    }

    const handleSessionListStatusModeChange = (newMode: SessionListStatusMode) => {
        setSessionListStatusMode(newMode)
        setIsSessionListStatusOpen(false)
    }

    const handleVoiceLanguageChange = (language: Language) => {
        setVoiceLanguage(language.code)
        if (language.code === null) {
            localStorage.removeItem('hapi-voice-lang')
        } else {
            localStorage.setItem('hapi-voice-lang', language.code)
        }
        setIsVoiceOpen(false)
    }

    const handleVoiceChange = (id: string | null) => {
        setVoiceId(id)
        writeStoredVoiceSelection(voiceBackend ?? 'elevenlabs', id)
        setIsVoicePickerOpen(false)
    }

    const handleVoiceBackendChange = (backend: VoiceBackendType) => {
        writeStoredVoiceBackendPreference(backend)
        setVoiceBackend(backend)
        setVoiceId(readStoredVoiceSelection(backend))
        setIsVoiceBackendOpen(false)
    }

    // Resolve configured backends, user preference, and voice selection for that backend
    useEffect(() => {
        if (!isVoicePlugin) return
        let cancelled = false
        setBackendFallback(false)
        fetchVoiceBackend(api).then((resp) => {
            if (cancelled) return
            setConfiguredVoiceBackends(resp.backends)
            const selected = resolveSelectedVoiceBackend(resp.backends, resp.backend)
            setVoiceBackend(selected)
            setVoiceId(readStoredVoiceSelection(selected))
        }).catch(() => {
            if (cancelled) return
            setBackendFallback(true)
            setConfiguredVoiceBackends(['elevenlabs'])
            setVoiceBackend('elevenlabs')
            setVoiceId(readStoredVoiceSelection('elevenlabs'))
        })
        return () => { cancelled = true }
    }, [api, isVoicePlugin, backendAttempt])

    // Fetch ElevenLabs voices only after hub reports elevenlabs backend
    useEffect(() => {
        if (!isVoicePlugin) return
        if (voiceBackend !== 'elevenlabs') {
            setDynamicVoices(null)
            return
        }
        let cancelled = false
        fetchVoices(api).then(voices => {
            if (!cancelled && voices.length > 0) setDynamicVoices(voices)
        })
        return () => { cancelled = true }
    }, [api, isVoicePlugin, voiceBackend])

    const handleVoicePreview = (previewUrl: string, voiceId: string, event: React.MouseEvent) => {
        event.stopPropagation()
        if (!previewUrl) return

        if (playingVoiceId === voiceId) {
            currentAudioRef.current?.pause()
            currentAudioRef.current = null
            setPlayingVoiceId(null)
            return
        }

        currentAudioRef.current?.pause()
        const audio = new Audio(previewUrl)
        currentAudioRef.current = audio
        setPlayingVoiceId(voiceId)
        audio.play().catch(() => setPlayingVoiceId(null))
        audio.addEventListener('ended', () => {
            setPlayingVoiceId(null)
            currentAudioRef.current = null
        })
    }

    useEffect(() => {
        return () => {
            currentAudioRef.current?.pause()
            currentAudioRef.current = null
            setPlayingVoiceId(null)
        }
    }, [])

    // Close dropdown when clicking outside
    useEffect(() => {
        if (!isOpen && !isAppearanceOpen && !isFontOpen && !isChatOpen && !isSessionListStatusOpen && !isVoiceOpen && !isVoiceBackendOpen && !isVoicePickerOpen) return

        const handleClickOutside = (event: MouseEvent) => {
            if (isOpen && containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setIsOpen(false)
            }
            if (isAppearanceOpen && appearanceContainerRef.current && !appearanceContainerRef.current.contains(event.target as Node)) {
                setIsAppearanceOpen(false)
            }
            if (isFontOpen && fontContainerRef.current && !fontContainerRef.current.contains(event.target as Node)) {
                setIsFontOpen(false)
            }
            if (isChatOpen && chatContainerRef.current && !chatContainerRef.current.contains(event.target as Node)) {
                setIsChatOpen(false)
            }
            if (isSessionListStatusOpen && sessionListStatusContainerRef.current && !sessionListStatusContainerRef.current.contains(event.target as Node)) {
                setIsSessionListStatusOpen(false)
            }
            if (isVoiceOpen && voiceContainerRef.current && !voiceContainerRef.current.contains(event.target as Node)) {
                setIsVoiceOpen(false)
            }
            if (isVoiceBackendOpen && voiceBackendPickerRef.current && !voiceBackendPickerRef.current.contains(event.target as Node)) {
                setIsVoiceBackendOpen(false)
            }
            if (isVoicePickerOpen && voicePickerContainerRef.current && !voicePickerContainerRef.current.contains(event.target as Node)) {
                setIsVoicePickerOpen(false)
            }
        }

        document.addEventListener('mousedown', handleClickOutside)
        return () => document.removeEventListener('mousedown', handleClickOutside)
    }, [isOpen, isAppearanceOpen, isFontOpen, isChatOpen, isSessionListStatusOpen, isVoiceOpen, isVoiceBackendOpen, isVoicePickerOpen])

    // Close on escape key
    useEffect(() => {
        if (!isOpen && !isAppearanceOpen && !isFontOpen && !isChatOpen && !isSessionListStatusOpen && !isVoiceOpen && !isVoiceBackendOpen && !isVoicePickerOpen) return

        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsOpen(false)
                setIsAppearanceOpen(false)
                setIsFontOpen(false)
                setIsChatOpen(false)
                setIsSessionListStatusOpen(false)
                setIsVoiceOpen(false)
                setIsVoiceBackendOpen(false)
                setIsVoicePickerOpen(false)
            }
        }

        document.addEventListener('keydown', handleEscape)
        return () => document.removeEventListener('keydown', handleEscape)
    }, [isOpen, isAppearanceOpen, isFontOpen, isChatOpen, isSessionListStatusOpen, isVoiceOpen, isVoiceBackendOpen, isVoicePickerOpen])

    return (
        <div className={isVoicePlugin ? pluginSurface : 'flex h-full min-h-0 flex-col'}>
            {isVoicePlugin ? <PluginHeader title={t('settings.voice.title')} onBack={goBack} /> :
            <div className="bg-[var(--app-bg)] pt-[var(--app-safe-area-top)]">
                <div className="mx-auto flex w-full max-w-[1000px] items-center gap-2 border-b border-[var(--app-border)] p-3">
                    <button
                        type="button"
                        aria-label={t('session.back')}
                        onClick={goBack}
                        className="flex size-11 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-fg)]"
                    >
                        <BackIcon />
                    </button>
                    <h1 className="flex-1 font-semibold">{t('settings.title')}</h1>
                    <div className="flex h-11 w-[60%] max-w-80 items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] pl-3 text-[var(--app-hint)] focus-within:ring-1 focus-within:ring-[var(--app-link)]">
                        <Search className="size-4 shrink-0" aria-hidden />
                        <input ref={searchInput} type="search" placeholder={t('settings.search')} aria-label={t('settings.search')}
                            autoComplete="off" className="h-full min-w-0 flex-1 bg-transparent text-base text-[var(--app-fg)] outline-none [&::-webkit-search-cancel-button]:hidden"
                            value={search} onChange={event => filterSettings(event.target.value)}
                            onKeyDown={event => {
                                if (event.key === 'Escape' && search && !event.nativeEvent.isComposing) {
                                    event.preventDefault()
                                    filterSettings('')
                                }
                            }} />
                        {search && <button className="grid size-11 shrink-0 place-items-center" type="button"
                            aria-label={t('sessions.search.clear')} onClick={() => { filterSettings(''); searchInput.current?.focus() }}>
                            <X className="size-4" aria-hidden />
                        </button>}
                    </div>
                </div>
            </div>}

            <div ref={scrollArea} className="app-scroll-y flex-1 min-h-0">
                <main className={isVoicePlugin ? pluginContent : 'mx-auto w-full max-w-[1000px] px-4 pb-[max(var(--app-safe-area-bottom),1rem)] pt-4 sm:px-6'}>
                    {props.pluginControl}
                    {isVoicePlugin ? (
                    <div className={`relative ${settingsSurface}`}>
                        {/* ── Connection & provider ── */}
                        <div>
                            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs font-medium">
                                {t('settings.voice.connection.title')}
                                {!showVoiceBackendChooser && !backendFallback && currentVoiceBackendLabel &&
                                    <StatusLabel tone="muted">{currentVoiceBackendLabel}</StatusLabel>}
                            </div>
                            {backendFallback && <div role="status" className="flex items-center justify-between gap-2 px-3">
                                <StatusLabel tone="warning" className="shrink">{t('settings.voice.backendFallback')}</StatusLabel>
                                <button type="button" className="min-h-11 shrink-0 text-sm text-[var(--app-link)]"
                                    onClick={() => retryBackend(n => n + 1)}>{t('message.retry')}</button>
                            </div>}
                            {showVoiceBackendChooser && (
                                <div ref={voiceBackendPickerRef} className="relative">
                                    <button type="button" onClick={() => setIsVoiceBackendOpen(!isVoiceBackendOpen)}
                                        className={pickerRow}
                                        aria-expanded={isVoiceBackendOpen} aria-haspopup="listbox">
                                        <span className="text-[var(--app-fg)]">{t('settings.voice.backend')}</span>
                                        <span className={pickerValue}>
                                            <span>{currentVoiceBackendLabel ?? t('settings.voice.voiceDefault')}</span>
                                            <ChevronDownIcon className={`transition-transform ${isVoiceBackendOpen ? 'rotate-180' : ''}`} />
                                        </span>
                                    </button>
                                    {isVoiceBackendOpen && (
                                        <div className="absolute right-3 top-full mt-1 min-w-[220px] max-h-[300px] overflow-y-auto rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg z-50"
                                            role="listbox" aria-label={t('settings.voice.backend')}>
                                            {configuredVoiceBackends.map((backend) => {
                                                const isSelected = voiceBackend === backend
                                                return (
                                                    <button key={backend} type="button" role="option" aria-selected={isSelected}
                                                        onClick={() => handleVoiceBackendChange(backend)}
                                                        className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${isSelected ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]' : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'}`}>
                                                        <span>{VOICE_BACKEND_LABELS[backend]}</span>
                                                        {isSelected && <span className="ml-2 text-[var(--app-link)]"><CheckIcon /></span>}
                                                    </button>
                                                )
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}
                            <div ref={voiceContainerRef} className="relative">
                                <button type="button" onClick={() => setIsVoiceOpen(!isVoiceOpen)}
                                    className={pickerRow}
                                    aria-expanded={isVoiceOpen} aria-haspopup="listbox">
                                    <span className="text-[var(--app-fg)]">{t('settings.voice.language')}</span>
                                    <span className={pickerValue}>
                                        <span>{currentVoiceLanguage ? currentVoiceLanguage.code === null ? t('settings.voice.autoDetect') : getLanguageDisplayName(currentVoiceLanguage) : t('settings.voice.autoDetect')}</span>
                                        <ChevronDownIcon className={`transition-transform ${isVoiceOpen ? 'rotate-180' : ''}`} />
                                    </span>
                                </button>
                                {isVoiceOpen && (
                                    <div className="absolute right-3 top-full mt-1 min-w-[200px] max-h-[300px] overflow-y-auto rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg z-50"
                                        role="listbox" aria-label={t('settings.voice.title')}>
                                        {voiceLanguages.map((lang) => {
                                            const isSelected = voiceLanguage === lang.code
                                            const displayName = lang.code === null ? t('settings.voice.autoDetect') : getLanguageDisplayName(lang)
                                            return (
                                                <button key={lang.code ?? 'auto'} type="button" role="option" aria-selected={isSelected}
                                                    onClick={() => handleVoiceLanguageChange(lang)}
                                                    className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${isSelected ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]' : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'}`}>
                                                    <span>{displayName}</span>
                                                    {isSelected && <span className="ml-2 text-[var(--app-link)]"><CheckIcon /></span>}
                                                </button>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                            <div ref={voicePickerContainerRef} className="relative">
                                <button type="button" onClick={() => setIsVoicePickerOpen(!isVoicePickerOpen)}
                                    className={pickerRow}
                                    aria-expanded={isVoicePickerOpen} aria-haspopup="listbox">
                                    <span className="text-[var(--app-fg)]">{t('settings.voice.voice')}</span>
                                    <span className={pickerValue}>
                                        <span className="min-w-0 text-right">
                                            <span className="block truncate">{currentVoiceName ?? t('settings.voice.voiceDefault')}</span>
                                        </span>
                                        <ChevronDownIcon className={`shrink-0 transition-transform ${isVoicePickerOpen ? 'rotate-180' : ''}`} />
                                    </span>
                                </button>
                                {isVoicePickerOpen && staticVoiceCatalog ? (
                                    <p className="px-4 pb-1 text-xs text-[var(--app-hint)]">{t('settings.voice.staticCatalogHint')}</p>
                                ) : null}
                                {isVoicePickerOpen && (
                                    <div className="absolute right-3 top-full z-50 mt-1 max-h-[300px] min-w-[260px] overflow-y-auto rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg"
                                        role="listbox" aria-label={t('settings.voice.voice')}>
                                        <div role="option" aria-selected={voiceId === null}
                                            className={`flex items-center w-full text-base transition-colors ${voiceId === null ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]' : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'}`}>
                                            <button type="button" onClick={() => handleVoiceChange(null)} className="flex min-h-11 flex-1 items-center justify-between px-3 py-2 text-left">
                                                <span>{t('settings.voice.voiceDefault')}</span>
                                                {voiceId === null && <span className="ml-2"><CheckIcon /></span>}
                                            </button>
                                        </div>
                                        {voiceOptions.map((voice) => {
                                            const isSelected = voiceId === voice.id
                                            const isPlaying = playingVoiceId === voice.id
                                            return (
                                                <div key={voice.id} role="option" aria-selected={isSelected}
                                                    className={`flex w-full items-start text-base transition-colors ${isSelected ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]' : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'}`}>
                                                    <button type="button" onClick={() => handleVoiceChange(voice.id)} className="flex min-h-11 min-w-0 flex-1 items-start justify-between px-3 py-2.5 text-left">
                                                        <span className="min-w-0 pr-2">
                                                            <span className="block font-medium leading-snug">
                                                                {voice.name}
                                                                {voice.category === 'cloned' && <span className="ml-2 text-xs font-normal text-[var(--app-hint)]">clone</span>}
                                                            </span>
                                                            {voice.description && <span className="mt-0.5 block text-xs leading-snug text-[var(--app-hint)]">{voice.description}</span>}
                                                        </span>
                                                        {isSelected && <span className="ml-2 shrink-0"><CheckIcon /></span>}
                                                    </button>
                                                    <button type="button" onClick={(e) => handleVoicePreview(voice.previewUrl, voice.id, e)}
                                                        aria-label={isPlaying ? 'Stop preview' : 'Preview voice'}
                                                        title={voicePreviewEnabled && voice.previewUrl ? (isPlaying ? 'Stop preview' : 'Preview voice') : voicePreviewEnabled ? t('settings.voice.preview.unavailable') : t('settings.voice.preview.elevenlabsOnly')}
                                                        disabled={!voicePreviewEnabled || !voice.previewUrl}
                                                        className={`flex size-11 shrink-0 items-center justify-center self-center ${voicePreviewEnabled && voice.previewUrl ? 'text-[var(--app-hint)] hover:text-[var(--app-fg)]' : 'text-[var(--app-divider)] cursor-not-allowed'}`}>
                                                        {isPlaying ? <StopIcon /> : <PlayIcon />}
                                                    </button>
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* ── How It Sounds ── */}
                        <div className="border-t border-[var(--app-divider)]">
                            <div className="px-3 pb-1 pt-2 text-xs font-medium text-[var(--app-fg)]">
                                {t('settings.voice.sounds.title')}
                            </div>
                            <VoiceSoundsControls t={t} voiceBackend={voiceBackend} />
                        </div>

                        {/* ── How it behaves ── */}
                        <div className="border-t border-[var(--app-divider)]">
                            <div className="px-3 pb-1 pt-2 text-xs font-medium text-[var(--app-fg)]">
                                {t('settings.voice.behaves.title')}
                            </div>
                            {/* Opening */}
                            <div className="px-4 py-2">
                                <p className="mb-2 text-[var(--app-fg)]">{t('settings.voice.opening.label')}</p>
                                <div className="flex gap-2">
                                    {(['greet', 'brief'] as const).map((opt) => (
                                        <button key={opt} type="button" onClick={() => handleVoiceOpeningChange(opt)}
                                            className={`min-h-11 flex-1 rounded-md border px-3 py-2 text-sm text-left transition-colors ${voiceOpening === opt ? 'border-[var(--app-link)] bg-[var(--app-link)]/10 text-[var(--app-link)]' : 'border-[var(--app-border)] text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'}`}>
                                            <span className="block font-medium">{t(`settings.voice.opening.${opt}`)}</span>
                                            <span className="block text-xs text-[var(--app-hint)] mt-0.5">{t(`settings.voice.opening.${opt}.hint`)}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <VoiceRespondsControls t={t} voiceBackend={voiceBackend} />
                        </div>

                        {/* ── Persona & instructions ── */}
                        <div className="border-t border-[var(--app-divider)]">
                            <div className="px-3 pb-1 pt-2 text-xs font-medium text-[var(--app-fg)]">
                                {t('settings.voice.persona.title')}
                            </div>
                            <VoicePersonaControls t={t} voiceBackend={voiceBackend} />
                        </div>

                        {/* ── Advanced ── */}
                        <div className="border-t border-[var(--app-divider)]">
                            <div className="px-3 pb-1 pt-2 text-xs font-medium text-[var(--app-fg)]">
                                {t('settings.voice.advanced.section.title')}
                            </div>
                            <VoiceDiagnosticsControls t={t} voiceBackend={voiceBackend} />
                        </div>
                    </div>
                    ) : (
                        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,25rem),1fr))] items-start gap-x-6 gap-y-5">
                            {!hasLeftColumn && !hasRightColumn && <p role="status" className="col-span-full py-8 text-center text-sm text-[var(--app-hint)]">{t('settings.noResults')}</p>}
                            <div hidden={!hasLeftColumn} className="min-w-0 space-y-5">
                                <SettingsGroup title={t('settings.chat.title')} matches={show.chat}>
                                    {show.chat.followUp && <CodexFollowUpSettings />}
                                    <div hidden={!show.chat.enter} ref={chatContainerRef} className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setIsChatOpen(!isChatOpen)}
                                            className={pickerRow}
                                            aria-expanded={isChatOpen}
                                            aria-haspopup="listbox"
                                        >
                                            <span className="text-[var(--app-fg)]">{t('settings.chat.enterBehavior')}</span>
                                            <span className={pickerValue}>
                                                <span>{t(currentComposerEnterBehaviorLabel)}</span>
                                                <ChevronDownIcon className={`transition-transform ${isChatOpen ? 'rotate-180' : ''}`} />
                                            </span>
                                        </button>

                                        {isChatOpen && (
                                            <div
                                                className="absolute right-3 top-full mt-1 min-w-[170px] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg overflow-hidden z-50"
                                                role="listbox"
                                                aria-label={t('settings.chat.enterBehavior')}
                                            >
                                                {composerEnterBehaviorOptions.map((opt) => {
                                                    const isSelected = composerEnterBehavior === opt.value
                                                    return (
                                                        <button
                                                            key={opt.value}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={isSelected}
                                                            onClick={() => handleComposerEnterBehaviorChange(opt.value)}
                                                            className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${
                                                                isSelected
                                                                    ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]'
                                                                    : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'
                                                            }`}
                                                        >
                                                            <span>{t(opt.labelKey)}</span>
                                                            {isSelected && (
                                                                <span className="ml-2 text-[var(--app-link)]">
                                                                    <CheckIcon />
                                                                </span>
                                                            )}
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                        )}
                                    </div>
                                    {show.chat.tools && <ComposerToolSettings />}
                                    <div hidden={!show.chat.timeout}><CommandTimeoutSettings /></div>
                                </SettingsGroup>
                                <SettingsGroup title={t('settings.group.sessions')} matches={show.sessions}>
                                    <div hidden={!show.sessions.daily}><BriefSettings /></div>
                                    <div hidden={!show.sessions.shortcuts}><SessionShortcutSettings /></div>
                                    <label hidden={!show.sessions.range} className="flex min-h-11 items-center justify-between gap-3 px-4">
                                        <span className="text-[var(--app-fg)]">{t('settings.display.sessionDisplayRange')}</span>
                                        <select
                                            value={sessionDisplayDays}
                                            onChange={(event) => setSessionDisplayDays(Number(event.target.value))}
                                            className="min-h-11 shrink-0 cursor-pointer rounded bg-transparent px-1 text-sm text-[var(--app-hint)]"
                                        >
                                            {SESSION_DISPLAY_DAY_OPTIONS.map((days) => (
                                                <option key={days} value={days}>
                                                    {t('settings.display.sessionDisplayRange.days', { days })}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    {api && show.sessions.cleanup && <SessionHistoryCleanup api={api} />}
                                    <button hidden={show.searching}
                                        type="button"
                                        onClick={() => setIsAdvancedOpen((value) => !value)}
                                        className={pickerRow}
                                        aria-expanded={isAdvancedOpen}
                                    >
                                        <span>{t('settings.advanced.title')}</span>
                                        <ChevronDownIcon className={`text-[var(--app-hint)] transition-transform ${isAdvancedOpen ? 'rotate-180' : ''}`} />
                                    </button>
                                    {isAdvancedOpen || show.searching ? <>
                                    {show.sessions.preview && <SessionPreviewLimitControl
                                        label={t('settings.display.sessionPreviewLimit')}
                                        value={sessionPreviewLimit}
                                        onChange={setSessionPreviewLimit}
                                        decreaseLabel={t('settings.display.sessionPreviewLimit.decrease')}
                                        increaseLabel={t('settings.display.sessionPreviewLimit.increase')}
                                    />}
                                    {show.sessions.recent && <KanbanRecentMinutesControl
                                        label={t('settings.display.kanbanRecentMinutes')}
                                        unit={t('settings.display.kanbanRecentMinutes.unit')}
                                        value={kanbanRecentMinutes}
                                        onChange={setKanbanRecentMinutes}
                                    />}
                                    {show.sessions.remove && <SettingsToggleRow title={t('settings.display.kanbanRecentAutoRemove')} checked={kanbanRecentAutoRemove} onChange={setKanbanRecentAutoRemove} />}
                                    {show.sessions.active && <SettingsToggleRow title={t('settings.display.activeSessionsOnly')} checked={showActiveSessionsOnly} onChange={setShowActiveSessionsOnly} />}
                                    <div hidden={!show.sessions.status} ref={sessionListStatusContainerRef} className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setIsSessionListStatusOpen(!isSessionListStatusOpen)}
                                            className={pickerRow}
                                            aria-expanded={isSessionListStatusOpen}
                                            aria-haspopup="listbox"
                                        >
                                            <span className="text-[var(--app-fg)]">{t('settings.display.sessionListStatus')}</span>
                                            <span className={pickerValue}>
                                                <span>{t(currentSessionListStatusModeLabel)}</span>
                                                <ChevronDownIcon className={`transition-transform ${isSessionListStatusOpen ? 'rotate-180' : ''}`} />
                                            </span>
                                        </button>

                                        {isSessionListStatusOpen && (
                                            <div
                                                className="absolute right-3 top-full mt-1 min-w-[220px] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg overflow-hidden z-50"
                                                role="listbox"
                                                aria-label={t('settings.display.sessionListStatus')}
                                            >
                                                {sessionListStatusModeOptions.map((opt) => {
                                                    const isSelected = sessionListStatusMode === opt.value
                                                    return (
                                                        <button
                                                            key={opt.value}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={isSelected}
                                                            onClick={() => handleSessionListStatusModeChange(opt.value)}
                                                            className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${
                                                                isSelected
                                                                    ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]'
                                                                    : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'
                                                            }`}
                                                        >
                                                            <span>{t(opt.labelKey)}</span>
                                                            {isSelected && (
                                                                <span className="ml-2 text-[var(--app-link)]">
                                                                    <CheckIcon />
                                                                </span>
                                                            )}
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                        )}
                                    </div>
                                    {show.sessions.status && sessionListStatusMode === 'detailed' ? (
                                        <div className="px-3 pb-3 text-xs text-[var(--app-hint)]">
                                            {t('settings.display.sessionListStatus.detailedDescription')}
                                        </div>
                                    ) : null}
                                    </> : null}
                                </SettingsGroup>
                                <SettingsGroup title={t('settings.group.devices')} matches={show.devices}>
                                    {show.devices.runner && <button type="button" className={pickerRow}
                                        onClick={() => void navigate({ to: '/devices', state: { featureOrigin: '/settings' } })}>
                                        {t('features.runner')}<ChevronRight size={16} aria-hidden />
                                    </button>}
                                    {show.devices.resources && <button type="button" className={pickerRow}
                                        onClick={() => void navigate({ to: '/devices', state: { featureOrigin: '/settings', launch: 'resources' } })}>
                                        {t('features.resources')}<ChevronRight size={16} aria-hidden />
                                    </button>}
                                </SettingsGroup>
                                <SettingsGroup title={t('settings.group.security')} matches={show.security}>
                                    {show.security.credentials && <button type="button" className={pickerRow}
                                        onClick={() => void navigate({ to: '/settings/credentials' })}>
                                        {t('plugins.credentials')}<ChevronRight size={16} aria-hidden />
                                    </button>}
                                    {show.security.mfa && <button type="button" className={pickerRow}
                                        onClick={() => void navigate({ to: '/plugins/mfa', state: { featureOrigin: '/settings' } })}>
                                        {t('mfa.title')}<ChevronRight size={16} aria-hidden />
                                    </button>}
                                </SettingsGroup>
                            </div>
                            <div hidden={!hasRightColumn} className="min-w-0 space-y-5">
                                <SettingsGroup title={t('settings.group.appearanceAndLanguage')} matches={show.display}>
                                    <div hidden={!show.display.theme} ref={appearanceContainerRef} className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setIsAppearanceOpen(!isAppearanceOpen)}
                                            className={pickerRow}
                                            aria-expanded={isAppearanceOpen}
                                            aria-haspopup="listbox"
                                        >
                                            <span className="text-[var(--app-fg)]">{t('settings.display.appearance')}</span>
                                            <span className={pickerValue}>
                                                <MotionIcon
                                                    icon={toMotionIcon(appearanceIcon)}
                                                    className="h-4 w-4"
                                                    data-motion-icon={appearanceIconState}
                                                    aria-hidden="true"
                                                />
                                                <span>{t(currentAppearanceLabel)}</span>
                                                <ChevronDownIcon className={`transition-transform ${isAppearanceOpen ? 'rotate-180' : ''}`} />
                                            </span>
                                        </button>

                                        {isAppearanceOpen && (
                                            <div
                                                className="absolute right-3 top-full mt-1 min-w-[160px] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg overflow-hidden z-50"
                                                role="listbox"
                                                aria-label={t('settings.display.appearance')}
                                            >
                                                {appearanceOptions.map((opt) => {
                                                    const isSelected = appearance === opt.value
                                                    return (
                                                        <button
                                                            key={opt.value}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={isSelected}
                                                            onClick={() => handleAppearanceChange(opt.value)}
                                                            className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${
                                                                isSelected
                                                                    ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]'
                                                                    : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'
                                                            }`}
                                                        >
                                                            <span>{t(opt.labelKey)}</span>
                                                            {isSelected && (
                                                                <span className="ml-2 text-[var(--app-link)]">
                                                                    <CheckIcon />
                                                                </span>
                                                            )}
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                        )}
                                    </div>
                                    <div hidden={!show.display.language} ref={containerRef} className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setIsOpen(!isOpen)}
                                            className={pickerRow}
                                            aria-expanded={isOpen}
                                            aria-haspopup="listbox"
                                        >
                                            <span className="text-[var(--app-fg)]">{t('settings.language.label')}</span>
                                            <span className={pickerValue}>
                                                <span>{currentLocale?.nativeLabel}</span>
                                                <ChevronDownIcon className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                                            </span>
                                        </button>

                                        {isOpen && (
                                            <div
                                                className="absolute right-3 top-full mt-1 min-w-[160px] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg overflow-hidden z-50"
                                                role="listbox"
                                                aria-label={t('settings.language.title')}
                                            >
                                                {locales.map((loc) => {
                                                    const isSelected = locale === loc.value
                                                    return (
                                                        <button
                                                            key={loc.value}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={isSelected}
                                                            onClick={() => handleLocaleChange(loc.value)}
                                                            className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${
                                                                isSelected
                                                                    ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]'
                                                                    : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'
                                                            }`}
                                                        >
                                                            <span>{loc.nativeLabel}</span>
                                                            {isSelected && (
                                                                <span className="ml-2 text-[var(--app-link)]">
                                                                    <CheckIcon />
                                                                </span>
                                                            )}
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                        )}
                                    </div>
                                    <div hidden={!show.display.font} ref={fontContainerRef} className="relative">
                                        <button
                                            type="button"
                                            onClick={() => setIsFontOpen(!isFontOpen)}
                                            className={pickerRow}
                                            aria-expanded={isFontOpen}
                                            aria-haspopup="listbox"
                                        >
                                            <span className="text-[var(--app-fg)]">{t('settings.display.fontSize')}</span>
                                            <span className={pickerValue}>
                                                <span>{currentFontScaleLabel}</span>
                                                <ChevronDownIcon className={`transition-transform ${isFontOpen ? 'rotate-180' : ''}`} />
                                            </span>
                                        </button>

                                        {isFontOpen && (
                                            <div
                                                className="absolute right-3 top-full mt-1 min-w-[140px] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] shadow-lg overflow-hidden z-50"
                                                role="listbox"
                                                aria-label={t('settings.display.fontSize')}
                                            >
                                                {fontScaleOptions.map((opt) => {
                                                    const isSelected = fontScale === opt.value
                                                    return (
                                                        <button
                                                            key={opt.value}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={isSelected}
                                                            onClick={() => handleFontScaleChange(opt.value)}
                                                            className={`flex min-h-11 w-full items-center justify-between px-3 py-2 text-base text-left transition-colors ${
                                                                isSelected
                                                                    ? 'text-[var(--app-link)] bg-[var(--app-subtle-bg)]'
                                                                    : 'text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'
                                                            }`}
                                                        >
                                                            <span>{opt.label}</span>
                                                            {isSelected && (
                                                                <span className="ml-2 text-[var(--app-link)]">
                                                                    <CheckIcon />
                                                                </span>
                                                            )}
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                        )}
                                    </div>
                                    {show.display.listFont && <SessionListFontSize />}
                                </SettingsGroup>
                                {api ? (
                                    <SettingsGroup title={t('prediction.group')} matches={show.assistant}>
                                        {show.assistant.growth && <button type="button" className={pickerRow}
                                            onClick={() => void navigate({ to: '/growth', state: { featureOrigin: '/settings' } })}>
                                            {t('growth.title')}<ChevronRight size={16} className="text-[var(--app-hint)]" />
                                        </button>}
                                        <PredictionSettingsRows visible={show.assistant} initialPanel={props.panel} />
                                        {show.assistant.api && <TextApiSettings api={api} />}
                                    </SettingsGroup>
                                ) : null}
                                {api ? (
                                    <SettingsGroup title={t('settings.group.integrations')} matches={show.services}>
                                        {show.services.bark && <button type="button" className={pickerRow}
                                            onClick={() => void navigate({ to: '/plugins/notifications', state: { featureOrigin: '/settings' } })}>
                                            {t('plugins.notifications.title')} · Bark<ChevronRight size={16} aria-hidden />
                                        </button>}
                                        {show.services.dingTalk && <DingTalkBotSettings api={api} />}
                                        {show.services.wechat && <WechatBotSettings api={api} />}
                                    </SettingsGroup>
                                ) : null}

                                <SettingsGroup title={t('settings.about.title')} matches={show.about}>
                                    <button hidden={!show.about.reload}
                                        type="button"
                                        onClick={forceReload}
                                        className={pickerRow}
                                    >
                                        <span>{t('settings.about.forceRefresh')}</span>
                                        <RefreshCw className="h-4 w-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                                    </button>
                                    <div hidden={!show.about.website} className="flex min-h-11 w-full items-center justify-between gap-3 px-4">
                                        <span className="text-[var(--app-fg)]">{t('settings.about.website')}</span>
                                        <a
                                            href="https://github.com/MapleStoryIdle/shapi"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex min-h-11 min-w-11 items-center text-sm text-[var(--app-link)] hover:underline"
                                        >
                                            GitHub
                                        </a>
                                    </div>
                                    <div hidden={!show.about.version} className="flex min-h-11 w-full items-center justify-between gap-3 px-4">
                                        <span className="text-[var(--app-fg)]">{t('settings.about.appVersion')}</span>
                                        <span className="text-sm text-[var(--app-hint)]">{__APP_VERSION__}</span>
                                    </div>
                                    <div hidden={!show.about.protocol} className="flex min-h-11 w-full items-center justify-between gap-3 px-4">
                                        <span className="text-[var(--app-fg)]">{t('settings.about.protocolVersion')}</span>
                                        <span className="text-sm text-[var(--app-hint)]">{PROTOCOL_VERSION}</span>
                                    </div>
                                </SettingsGroup>
                            </div>
                        </div>
                    )}
                </main>
            </div>
        </div>
    )
}

export default function SettingsPage() {
    const state = useLocation({ select: location => location.state })
    const panel = state.launch === 'library' || state.launch === 'prediction' ? state.launch : undefined
    return <SettingsPageContent search={state.settingsSearch} panel={panel} />
}
