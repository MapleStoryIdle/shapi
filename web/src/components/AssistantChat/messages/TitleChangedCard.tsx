import { PencilLine } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from '@/lib/use-translation'

export function TitleChangedCard({ title, timestamp }: { title: string; timestamp?: ReactNode }) {
    const { t } = useTranslation()
    const name = title.trim()

    return (
        <div data-title-change-event className="mx-auto flex w-fit max-w-[min(92%,26rem)] items-center gap-2.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-left shadow-[0_1px_3px_rgb(0_0_0/0.04)]">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--app-markdown-link)_9%,transparent)] text-[var(--app-markdown-link)]">
                <PencilLine className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-x-4 text-[11px] leading-4 text-[var(--app-hint)]">
                    <span>{t('agentEvent.titleChanged')}</span>
                    {timestamp}
                </div>
                {name && <div dir="auto" className="mt-0.5 text-[13px] font-medium leading-5 text-[var(--app-fg)] [overflow-wrap:anywhere]">{name}</div>}
            </div>
        </div>
    )
}
