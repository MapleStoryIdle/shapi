import { useAssistantApi, type ThreadMessage } from '@assistant-ui/react'
import { useEvolution } from '@/lib/evolution'
import { requestIntent } from '@hapi/protocol/schemas'
import type { PromptOptimizeInput, PromptOptimizeMode } from '@hapi/protocol/schemas'
import { Check, CheckCircle2, ChevronDown, Loader2, Sparkles, X } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import type { SessionDetailSource } from '@/components/session-details/types'
import { useTranslation } from '@/lib/use-translation'
import type { HappyChatMessageMetadata } from '@/lib/assistant-runtime'

const MODES: readonly PromptOptimizeMode[] = ['smart', 'concise', 'requirements', 'development', 'debug', 'design', 'team']
const DEADLINE = 30_000
type Settings = { mode: PromptOptimizeMode; context: boolean }
type Rewrite = { original: string; result: string; settings: Settings; undo: string | null }
type Ready = { kind: 'ready' } & Rewrite
type Status = { kind: 'loading'; previous: Ready | null; preview?: string } | { kind: 'error'; code: string; previous: Ready | null } | Ready
type Request = { controller: AbortController; timer: ReturnType<typeof setTimeout>; snapshot: string; edited: boolean }

function storedMode(key: string): PromptOptimizeMode | undefined {
    try {
        const value = localStorage.getItem(key)
        return MODES.find(mode => mode === value)
    } catch { return undefined }
}

// Only visible chat prose. Never include tool calls, reasoning, or attachment data.
export function recentPromptContext(messages: readonly ThreadMessage[]): PromptOptimizeInput['context'] {
    const context: NonNullable<PromptOptimizeInput['context']> = []
    for (let i = messages.length - 1; i >= 0 && context.length < 6; i--) {
        const message = messages[i]
        const kind = (message.metadata.custom as Partial<HappyChatMessageMetadata>)?.kind
        if (message.role === 'system' || (kind && kind !== 'assistant' && kind !== 'user')) continue
        const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim()
        if (text) context.unshift({ role: message.role, text: text.slice(0, 1000) })
    }
    return context
}

function errorCode(error: unknown): string {
    if (error instanceof Error && error.name === 'TimeoutError') return 'optimizer_timeout'
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
        switch (error.code) {
            case 'invalid_prompt': case 'runner_offline': case 'runner_update_required': case 'optimizer_busy':
            case 'optimizer_timeout': case 'text_api_config': case 'text_api_auth': case 'text_api_unavailable':
            case 'text_api_response': case 'text_api_rate_limit': return error.code
        }
    }
    return 'optimizer_failed'
}

type PromptEditor = {
    source?: SessionDetailSource
    text: string
    disabled: boolean
    write: (text: string) => void
}

export function usePromptOptimizer({ source, text, disabled, write }: PromptEditor) {
    const { t } = useTranslation()
    const assistant = useAssistantApi()
    const preferenceKey = 'shapi:prompt-mode:' + (source?.scope ?? 'local')
    const [manualMode, setDefaultMode] = useState(() => storedMode(preferenceKey))
    const { rules, vote } = useEvolution()
    const intent = requestIntent(text)
    const learned = rules.find(r => r.domain === 'prompt' && r.slot === intent)?.choice
    const defaultMode = manualMode ?? MODES.find(m => m === learned) ?? 'smart'
    const [options, setOptions] = useState<Settings | null>(null)
    const [comparing, setComparing] = useState(false)
    const [status, setStatus] = useState<Status | null>(null)
    const request = useRef<Request | null>(null)
    const current = useRef({ disabled, write })
    const stop = useCallback(() => {
        const running = request.current
        if (!running) return
        request.current = null
        clearTimeout(running.timer)
        running.controller.abort()
    }, [])
    const reset = useCallback(() => {
        stop()
        setStatus(null)
        setComparing(false)
        setOptions(null)
    }, [stop])
    useLayoutEffect(() => {
        current.current = { disabled, write }
        if (request.current && text !== request.current.snapshot) request.current.edited = true
        if (!text.trim()) reset()
    }, [text, disabled, write, reset])
    // Both native and managed composers are keyed by session. Cancel before a new one mounts.
    useLayoutEffect(() => stop, [stop])
    const draft = () => assistant.composer().getState().text
    const dismiss = () => {
        stop()
        const previous = status && status.kind !== 'ready' ? status.previous : null
        setStatus(previous?.result === draft() ? previous : null)
    }
    const optimize = async (settings: Settings, original = draft(), undo = draft()) => {
        if (request.current || !original.trim() || disabled) return
        setOptions(null)
        setComparing(false)
        const previous = status?.kind === 'ready' ? status : status?.previous ?? null
        if (!source?.machineId || original.length > 16_000) {
            setStatus({ kind: 'error', code: !source?.machineId ? 'runner_offline' : 'invalid_prompt', previous })
            return
        }
        const controller = new AbortController()
        const timer = setTimeout(() => {
            if (request.current?.controller !== controller) return
            stop()
            setStatus({ kind: 'error', code: 'optimizer_timeout', previous })
        }, DEADLINE)
        const running: Request = { controller, timer, snapshot: draft(), edited: false }
        request.current = running
        setStatus({ kind: 'loading', previous })
        try {
            const input: PromptOptimizeInput = { mode: settings.mode, text: original }
            if (settings.context) input.context = recentPromptContext(assistant.thread().getState().messages)
            const response = await source.api.optimizePrompt(source.machineId, input, controller.signal, preview => {
                if (request.current === running && !running.edited) setStatus({ kind: 'loading', previous, preview })
            })
            if (request.current !== running) return
            const result = response.text.trim()
            if (!result) throw new Error('Empty rewrite')
            const canApply = !running.edited && !current.current.disabled && draft() === running.snapshot
            if (canApply) current.current.write(result)
            setStatus({ kind: 'ready', original, result, settings, undo: canApply ? undo : null })
        } catch (error) {
            if (request.current === running) setStatus({ kind: 'error', code: errorCode(error), previous })
        } finally {
            clearTimeout(timer)
            if (request.current === running) request.current = null
        }
    }

    const press = useRef<{ id: number; timer: ReturnType<typeof setTimeout> } | null>(null)
    const held = useRef(false)
    const release = useCallback((event?: { pointerId: number }) => {
        if (!press.current || (event && event.pointerId !== press.current.id)) return
        clearTimeout(press.current.timer)
        press.current = null
    }, [])
    const bindButton = useCallback((node: HTMLButtonElement | null) => {
        if (!node) return
        // The drawer or the expanding composer can move Send under a held finger.
        // Cancel only the retargeted compatibility click, not normal taps or pointerdown.
        const finish = (event: TouchEvent) => {
            const point = event.changedTouches[0]
            if (held.current || (point && !node.contains(document.elementFromPoint(point.clientX, point.clientY)))) {
                event.preventDefault()
            }
        }
        node.addEventListener('touchend', finish, { passive: false })
        return () => {
            node.removeEventListener('touchend', finish)
            release()
        }
    }, [release])
    const openOptions = () => {
        release()
        if (text.trim() && !disabled && !request.current) setOptions({ mode: defaultMode, context: false })
    }
    const busy = status?.kind === 'loading'
    const applied = status?.kind === 'ready' && status.undo !== null && status.result === text
    const runDefault = () => void optimize({ mode: defaultMode, context: false })
    const button = (
        <button ref={bindButton} type="button" disabled={disabled || busy} title={t('promptAssist.hold')}
            aria-label={t('promptAssist.optimize')}
            className="flex h-[42px] min-w-[42px] shrink-0 touch-manipulation select-none items-center justify-center gap-1 rounded-xl px-2 text-xs font-medium text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-link)] disabled:opacity-50 [-webkit-touch-callout:none]"
            onPointerDown={event => {
                if (event.button !== 0) return
                release()
                held.current = false
                press.current = { id: event.pointerId, timer: setTimeout(() => { held.current = true; openOptions() }, 450) }
            }}
            onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
            onContextMenu={event => { event.preventDefault(); held.current = true; openOptions() }}
            onKeyDown={event => {
                if (event.key === 'ArrowDown') { event.preventDefault(); openOptions() }
            }}
            onClick={event => {
                if (event.detail !== 0 && held.current) { held.current = false; return }
                runDefault()
            }}>
            {busy ? <Loader2 size={17} className="animate-spin" /> : <Sparkles size={17} />}
            <span className="max-sm:sr-only">{t('promptAssist.optimize')}</span>
        </button>
    )
    const actionClass = 'shrink-0 rounded-lg px-2 py-2 text-xs font-medium text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-50'
    const feedback = status && (
        <div className="mb-1 flex flex-wrap items-center gap-x-0.5 rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] py-0.5 pl-3 pr-1 text-xs text-[var(--app-fg)]" data-testid="prompt-feedback">
            <span className="mr-auto flex min-w-0 flex-1 items-center gap-1.5 py-1" role="status">
                {status.kind === 'ready' ? <CheckCircle2 size={14} className="text-[var(--app-link)]" /> : null}
                {status.kind === 'loading' ? status.preview
                    ? <span className="line-clamp-2 [overflow-wrap:anywhere]" aria-live="off">{status.preview}</span>
                    : t('promptAssist.working') : status.kind === 'error'
                    ? t('promptAssist.' + status.code) : t(applied ? 'promptAssist.applied' : 'promptAssist.suggestion')}
            </span>
            {status.kind === 'loading' ? (
                <button type="button" className={actionClass} onClick={dismiss}>{t('button.cancel')}</button>
            ) : (
                <>
                    {status.kind === 'ready' && applied ? <>
                        <button type="button" className={actionClass} disabled={disabled} onClick={() => {
                            if (status.undo !== null && draft() === status.result) {
                                vote({ domain: 'prompt', slot: requestIntent(status.original), choice: status.settings.mode, positive: false })
                                write(status.undo)
                            }
                            reset()
                        }}>{t('promptAssist.undo')}</button>
                        <button type="button" className={actionClass} disabled={disabled}
                            onClick={() => void optimize(status.settings, status.original, status.undo ?? status.original)}>
                            {t('promptAssist.redo')}
                        </button>
                    </> : null}
                    {status.kind === 'ready' && <button type="button" className={actionClass} onClick={() => setComparing(true)}>
                        {t(applied ? 'promptAssist.compare' : 'promptAssist.view')}
                    </button>}
                    <button type="button" aria-label={t('promptAssist.close')} className={actionClass} onClick={dismiss}><X size={15} /></button>
                </>
            )}
        </div>
    )

    const dialogs = options ? (
        <BottomDrawer open desktopDialog desktopClassName="max-w-md" title={t('promptAssist.settings')}
            onOpenChange={open => { if (!open) setOptions(null) }}
            footer={<Button type="button" className="w-full gap-2" disabled={disabled}
                onClick={() => void optimize(options)}><Sparkles size={16} />{t('promptAssist.optimize')}</Button>}>
            <div className="grid grid-cols-2 gap-2">
                {MODES.map(mode => (
                    <button key={mode} type="button" aria-pressed={options.mode === mode}
                        onClick={() => setOptions({ ...options, mode })}
                        className={'flex min-h-11 items-center justify-between rounded-xl border px-3 py-2 text-left text-sm transition-colors '
                            + (mode === 'smart' ? 'col-span-2 ' : '')
                            + (options.mode === mode ? 'border-[var(--app-link)] bg-[var(--app-link)]/5 text-[var(--app-link)]' : 'border-[var(--app-border)] text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]')}>
                        {t('promptAssist.mode.' + mode)}
                        {options.mode === mode ? <Check size={16} /> : null}
                    </button>
                ))}
            </div>
            <div className="mt-3 flex min-h-11 items-center justify-between gap-2">
                <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" checked={options.context} className="size-4 accent-[var(--app-link)]"
                        onChange={event => setOptions({ ...options, context: event.target.checked })} />
                    {t('promptAssist.context')}
                </label>
                <button type="button" disabled={defaultMode === options.mode} className={actionClass} onClick={() => {
                    setDefaultMode(options.mode)
                    try { localStorage.setItem(preferenceKey, options.mode) } catch { /* In-memory preference still works. */ }
                }}>{t(defaultMode === options.mode ? 'promptAssist.default' : 'promptAssist.setDefault')}</button>
            </div>
        </BottomDrawer>
    ) : comparing && status?.kind === 'ready' ? (
        <BottomDrawer open desktopDialog desktopClassName="max-w-xl" title={t('promptAssist.compare')}
            onOpenChange={open => { if (!open) setComparing(false) }}
            footer={!applied ? <Button type="button" className="w-full" disabled={disabled} onClick={() => {
                const undo = draft()
                write(status.result)
                setStatus({ ...status, undo })
                setComparing(false)
            }}>{t('promptAssist.replace')}</Button> : undefined}>
            <div className="space-y-2 text-sm">
                <h3 className="text-xs font-medium text-[var(--app-hint)]">{t(applied ? 'promptAssist.original' : 'promptAssist.current')}</h3>
                <p className="whitespace-pre-wrap break-words rounded-xl bg-[var(--app-subtle-bg)] p-3">{applied ? status.original : text}</p>
                <h3 className="flex items-center gap-1 pt-2 text-xs font-medium text-[var(--app-link)]">
                    <ChevronDown size={14} />{t('promptAssist.optimized')}
                </h3>
                <p className="whitespace-pre-wrap break-words rounded-xl bg-[var(--app-link)]/5 p-3">{status.result}</p>
            </div>
        </BottomDrawer>
    ) : null
    const recordSend = (value: string) => {
        if (status?.kind === 'ready' && status.undo !== null && value.trim() === status.result && status.result !== status.original.trim()) {
            vote({ domain: 'prompt', slot: requestIntent(status.original), choice: status.settings.mode, positive: true })
        }
    }
    return { button, feedback, dialogs, busy, reset, openOptions, recordSend }
}
