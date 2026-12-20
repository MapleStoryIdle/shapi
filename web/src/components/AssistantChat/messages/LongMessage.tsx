import { useState } from 'react'
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from 'lucide-react'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { DetailCopyButton } from '@/components/ui/DetailCopyButton'
import { useTranslation } from '@/lib/use-translation'

// Check before parsing directives or Markdown. Hiding the rendered tree with CSS
// still blocks the thread on large pasted logs.
export const MAX_CHAT_MARKDOWN_LENGTH = 32 * 1024
const PAGE_SIZE = 8192

// Adjacent pages use the same boundary, including for emoji and Windows newlines.
function boundary(text: string, offset: number) {
    if (offset >= text.length) return text.length
    if (offset <= 0) return 0
    const next = text.charCodeAt(offset)
    return (next >= 0xdc00 && next <= 0xdfff) || (next === 10 && text[offset - 1] === '\r')
        ? offset - 1 : offset
}

const control = 'grid size-11 shrink-0 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)] disabled:opacity-30'

function MessagePages({ text }: { text: string }) {
    const { t } = useTranslation()
    const [page, setPage] = useState(0)
    const count = Math.ceil(text.length / PAGE_SIZE)
    const index = Math.min(page, count - 1)
    const start = boundary(text, index * PAGE_SIZE)
    const end = boundary(text, (index + 1) * PAGE_SIZE)
    return <div className="flex h-full min-h-0 flex-col" data-message-details-ignore="">
        <pre key={index} tabIndex={0}
            className="min-h-0 flex-1 overflow-auto overscroll-contain whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
            {text.slice(start, end)}
        </pre>
        <div className="mt-2 flex shrink-0 items-center justify-center border-t border-[var(--app-divider)]">
            <button type="button" className={control} aria-label={t('message.firstPage')} disabled={!index}
                onClick={() => setPage(0)}><ChevronFirst className="size-4" /></button>
            <button type="button" className={control} aria-label={t('message.previousPage')} disabled={!index}
                onClick={() => setPage(index - 1)}><ChevronLeft className="size-4" /></button>
            <span className="px-1 text-xs tabular-nums" aria-live="polite">{index + 1}/{count}</span>
            <button type="button" className={control} aria-label={t('message.nextPage')} disabled={index === count - 1}
                onClick={() => setPage(index + 1)}><ChevronRight className="size-4" /></button>
            <button type="button" className={control} aria-label={t('message.lastPage')} disabled={index === count - 1}
                onClick={() => setPage(count - 1)}><ChevronLast className="size-4" /></button>
        </div>
    </div>
}

export function LongMessage({ text }: { text: string }) {
    const { t } = useTranslation()
    const head = text.slice(0, boundary(text, 240)).split(/\r\n?|\n/, 4).join('\n').trimEnd()
    const tail = text.slice(boundary(text, text.length - 160)).split(/\r\n?|\n/).slice(-3).join('\n').trimStart()
    return <div className="min-w-0 [overflow-wrap:anywhere]">
        <div className="whitespace-pre-wrap">{head}{'\n…\n'}{tail}</div>
        <ChatDetailDialog title={t('message.fullText')} fixedHeight bodyClassName="overflow-hidden"
            trigger={<button type="button" className="mt-1 min-h-8 text-sm underline underline-offset-4">
                {t('message.viewPages', { count: Math.ceil(text.length / PAGE_SIZE) })}
            </button>}
            accessory={<DetailCopyButton value={text} label={t('message.copyFullText')} showLabel />}>
            <MessagePages text={text} />
        </ChatDetailDialog>
    </div>
}
