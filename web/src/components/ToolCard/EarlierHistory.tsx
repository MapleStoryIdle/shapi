import { useEffect, useRef, useState } from 'react'
import { useHappyChatContext } from '@/components/AssistantChat/context'
import { useTranslation } from '@/lib/use-translation'

const MAX_ATTEMPTS = 3
type Phase = 'ready' | 'loading' | 'backoff' | 'paused' | 'more'

// Mounted only for an expanded, incomplete group. One request at a time,
// including while the thread is loading its own history. Never retry forever.
export function EarlierHistory() {
    const { t } = useTranslation()
    const { hasMoreMessages, isLoadingMoreMessages, loadOlderMessagesPreservingScroll } = useHappyChatContext()
    const [phase, setPhase] = useState<Phase>('ready')
    const attempts = useRef(0)
    const busy = useRef(false)
    const [visible, setVisible] = useState(() => typeof document !== 'undefined' && !document.hidden)
    useEffect(() => {
        const update = () => setVisible(!document.hidden)
        document.addEventListener('visibilitychange', update)
        return () => document.removeEventListener('visibilitychange', update)
    }, [])
    useEffect((): void | (() => void) => {
        if (!visible || !hasMoreMessages || isLoadingMoreMessages || busy.current) return
        if (phase === 'backoff') {
            const timer = setTimeout(() => setPhase('ready'), attempts.current === 1 ? 300 : 900)
            return () => clearTimeout(timer)
        }
        if (phase !== 'ready') return
        busy.current = true
        const last = ++attempts.current >= MAX_ATTEMPTS
        setPhase('loading')
        void loadOlderMessagesPreservingScroll().then(loaded => {
            busy.current = false
            if (loaded) setPhase(last ? 'more' : 'ready')
            else setPhase(last ? 'paused' : 'backoff')
        }, () => {
            busy.current = false
            setPhase('paused')
        })
    }, [phase, visible, hasMoreMessages, isLoadingMoreMessages, loadOlderMessagesPreservingScroll])

    if (hasMoreMessages && (phase === 'paused' || phase === 'more')) {
        return (
            <button type="button" className="min-h-8 pl-[15px] text-xs text-[var(--app-link)] pointer-coarse:min-h-11"
                onClick={() => {
                    // User retries are single requests, not another automatic burst.
                    attempts.current = MAX_ATTEMPTS - 1
                    setPhase('ready')
                }}>
                {t(phase === 'paused' ? 'execution.retryHistory' : 'execution.loadHistory')}
            </button>
        )
    }
    return (
        <div className="pl-[15px] text-xs text-[var(--app-hint)]">
            {t(hasMoreMessages ? 'toolGroup.loadingOlderHistory' : 'toolGroup.historyUnavailable')}
        </div>
    )
}
