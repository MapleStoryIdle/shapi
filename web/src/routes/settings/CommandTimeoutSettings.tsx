import { useId, useState, type FormEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import {
    COMMAND_TIMEOUT_MAX_MINUTES,
    COMMAND_TIMEOUT_MIN_MINUTES,
    CommandTimeoutPolicySchema,
    CommandWatchKindSchema,
    DEFAULT_COMMAND_TIMEOUT_POLICY,
    type CommandTimeoutPolicy,
    type CommandWatchKind
} from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { saveCommandTimeoutPolicy, useSavedCommandTimeoutPolicy } from '@/lib/command-timeout-preferences'
import { useTranslation } from '@/lib/use-translation'

const kinds = CommandWatchKindSchema.options

function toDraft(policy: CommandTimeoutPolicy): Record<CommandWatchKind, string> {
    return {
        read: String(policy.read),
        command: String(policy.command),
        typecheck: String(policy.typecheck),
        test: String(policy.test),
        build: String(policy.build)
    }
}

export function CommandTimeoutSettings() {
    const { t } = useTranslation()
    const savedPolicy = useSavedCommandTimeoutPolicy()
    const initial = savedPolicy ?? DEFAULT_COMMAND_TIMEOUT_POLICY
    const limitsId = useId()
    const scopeId = useId()
    const [autoStop, setAutoStop] = useState(initial.autoStop)
    const [thresholds, setThresholds] = useState(() => toDraft(initial))
    const [status, setStatus] = useState<'saved' | 'failed' | null>(null)
    const draft = CommandTimeoutPolicySchema.safeParse({
        autoStop,
        read: Number(thresholds.read),
        command: Number(thresholds.command),
        typecheck: Number(thresholds.typecheck),
        test: Number(thresholds.test),
        build: Number(thresholds.build)
    })
    const canSave = draft.success && (!savedPolicy || draft.data.autoStop !== initial.autoStop
        || kinds.some(kind => draft.data[kind] !== initial[kind]))

    function save(policy: CommandTimeoutPolicy) {
        setStatus(saveCommandTimeoutPolicy(policy) ? 'saved' : 'failed')
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (draft.success && canSave) save(draft.data)
    }

    function restoreDefaults() {
        setAutoStop(false)
        setThresholds(toDraft(DEFAULT_COMMAND_TIMEOUT_POLICY))
        save(DEFAULT_COMMAND_TIMEOUT_POLICY)
    }

    return (
        <details className="group/command-timeout">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 hover:bg-[var(--app-subtle-bg)] [&::-webkit-details-marker]:hidden">
                {t('commandWatch.settings.title')}
                <ChevronDown aria-hidden className="size-4 shrink-0 text-[var(--app-hint)] transition-transform group-open/command-timeout:rotate-180" />
            </summary>
            <form className="space-y-3 border-t border-[var(--app-border)] px-4 py-3" onSubmit={submit}>
                <p id={scopeId} className="text-sm text-[var(--app-hint)]">{t('commandWatch.settings.scope')}</p>
                <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
                    <span>{t('commandWatch.settings.autoStop')}</span>
                    <span className="relative flex h-5 w-9 shrink-0 items-center">
                        <input
                            type="checkbox"
                            className="peer sr-only"
                            checked={autoStop}
                            aria-describedby={scopeId}
                            onChange={event => { setAutoStop(event.currentTarget.checked); setStatus(null) }}
                        />
                        <span aria-hidden className="absolute inset-0 rounded-full bg-[var(--app-border)] peer-checked:bg-[var(--app-accent)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--app-link)]" />
                        <span aria-hidden className="absolute left-0.5 size-4 rounded-full bg-[var(--app-bg)] transition-transform peer-checked:translate-x-4" />
                    </span>
                </label>
                <fieldset>
                    <legend id={limitsId} className="text-sm text-[var(--app-hint)]">
                        {t('commandWatch.settings.range', { min: COMMAND_TIMEOUT_MIN_MINUTES, max: COMMAND_TIMEOUT_MAX_MINUTES })}
                    </legend>
                    <div className="divide-y divide-[var(--app-border)]">
                        {kinds.map(kind => (
                            <label key={kind} className="flex min-h-11 items-center justify-between gap-3">
                                {t(`commandWatch.kind.${kind}`)}
                                <input
                                    className="my-1 min-h-9 w-20 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-2 text-right text-sm tabular-nums focus-visible:outline-2 focus-visible:outline-[var(--app-link)]"
                                    type="number"
                                    inputMode="numeric"
                                    required
                                    min={COMMAND_TIMEOUT_MIN_MINUTES}
                                    max={COMMAND_TIMEOUT_MAX_MINUTES}
                                    step={1}
                                    value={thresholds[kind]}
                                    aria-describedby={limitsId}
                                    onChange={event => { setThresholds({ ...thresholds, [kind]: event.currentTarget.value }); setStatus(null) }}
                                />
                            </label>
                        ))}
                    </div>
                </fieldset>
                <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="outline" onClick={restoreDefaults}>
                        {t('commandWatch.settings.reset')}
                    </Button>
                    <Button type="submit" disabled={!canSave}>{t('commandWatch.settings.save')}</Button>
                </div>
                {status ? <p role="status" className="text-sm text-[var(--app-hint)]">{t(`commandWatch.settings.${status}`)}</p> : null}
            </form>
        </details>
    )
}
