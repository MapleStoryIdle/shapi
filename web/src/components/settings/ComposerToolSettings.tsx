import { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { composerTools, saveComposerTools, toolLimit, useComposerTools, type ComposerTool } from '@/hooks/useComposerTools'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { useTranslation } from '@/lib/use-translation'

const labels: Record<ComposerTool, string> = {
    attach: 'composer.attach', permission: 'misc.permissionMode', skill: 'composer.skills.title',
    terminal: 'plugins.terminal.title', schedule: 'composer.scheduleSend', scratch: 'scratchlist.title',
    plan: 'composer.planMode', goal: 'composer.goalMode', prompts: 'promptLibrary.title', web: 'composer.tools.web'
}

export function ComposerToolSettings() {
    const { t } = useTranslation()
    const current = useMobileSheet()
    const [mobile, setMobile] = useState(current)
    const [failed, setFailed] = useState(false)
    const selected = useComposerTools(mobile)
    const max = toolLimit(mobile)
    const save = (tools: ComposerTool[] | null) => setFailed(!saveComposerTools(mobile, tools))
    return <details className="group/tools">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 hover:bg-[var(--app-subtle-bg)] [&::-webkit-details-marker]:hidden">
            {t('composer.tools.title')}
            <ChevronDown className="size-4 text-[var(--app-hint)] group-open/tools:rotate-180" />
        </summary>
        <div className="px-4 pb-3">
            <div className="mb-2 flex items-center gap-2">
                <div className="flex rounded-xl bg-[var(--app-subtle-bg)] p-1">
                    {[true, false].map(phone => <button key={String(phone)} type="button" aria-pressed={mobile === phone}
                        onClick={() => { setMobile(phone); setFailed(false) }}
                        className="min-h-9 rounded-lg px-3 text-sm text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm">
                        {t(phone ? 'composer.tools.phone' : 'composer.tools.desktop')}
                    </button>)}
                </div>
                <span role="status" className="text-sm tabular-nums text-[var(--app-hint)]">{selected.length}/{max}</span>
                <button type="button" onClick={() => save(null)} className="ml-auto min-h-11 text-sm text-[var(--app-link)]">
                    {t('composer.tools.reset')}
                </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {composerTools.map(item => {
                    const active = selected.includes(item)
                    return <button key={item} type="button" aria-pressed={active} disabled={!active && selected.length >= max}
                        className="flex min-h-11 items-center justify-between gap-1 rounded-xl bg-[var(--app-subtle-bg)] px-3 text-left text-sm disabled:opacity-40 aria-pressed:bg-[color-mix(in_srgb,var(--app-link)_10%,transparent)] aria-pressed:text-[var(--app-link)]"
                        onClick={() => save(active ? selected.filter(value => value !== item) : [...selected, item])}>
                        {t(labels[item])}{active && <Check aria-hidden className="size-4 shrink-0" />}
                    </button>
                })}
            </div>
            {failed && <p role="alert" className="mt-2 text-sm text-red-500">{t('composer.tools.failed')}</p>}
        </div>
    </details>
}
