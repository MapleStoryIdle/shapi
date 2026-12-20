import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from '@/lib/use-translation'
import type { Session } from '@/types/api'

// A native snapshot can land between two adjacent operations. Only soften
// that gap (undefined); an explicit clear, input request or turn end wins.
export function useDisplayOperation(kind: Session['liveOperation']) {
    const [recent, setRecent] = useState(kind)
    useEffect(() => {
        if (kind !== undefined) {
            if (recent !== kind) setRecent(kind)
        } else if (recent) {
            const timer = setTimeout(() => setRecent(undefined), 1200)
            return () => clearTimeout(timer)
        }
        return undefined
    }, [kind, recent])
    return kind === undefined ? recent : kind
}

function subscribeVisibility(update: () => void) {
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
}

const noSubscription = () => () => {}

export function RemoteServerIcon({ active = false }: { active?: boolean }) {
    const visible = useSyncExternalStore(active ? subscribeVisibility : noSubscription, () => document.visibilityState === 'visible', () => false)
    return <svg aria-hidden className="size-[17px] shrink-0" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <RemoteGlyph animate={active && visible} />
    </svg>
}

function RemoteGlyph({ animate }: { animate: boolean }) {
    return <>
        <rect x="2" y="3" width="20" height="7" rx="2" />
        <rect x="2" y="14" width="20" height="7" rx="2" />
        <path d="M6 6.5h4M6 17.5h4" />
        <circle className={animate ? 'operation-lamp' : undefined} cx="17.5" cy="6.5" r="1.35" fill="currentColor" stroke="none" />
        <circle className={animate ? 'operation-lamp' : undefined} cx="17.5" cy="17.5" r="1.35" fill="currentColor" stroke="none" />
    </>
}

export function SessionOperation({ kind, compact, target, onOpen }: {
    kind: NonNullable<Session['liveOperation']>
    compact?: boolean
    target?: string
    onOpen?: () => void
}) {
    const { t } = useTranslation()
    const visible = useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible', () => false)
    const detail = !compact && target
    const label = detail ? t(`session.operation.target.${kind}`, { target: detail }) : t(`session.operation.${kind}`)
    // Let CSS elide the middle only when the available width requires it.
    const chars = detail ? Array.from(detail) : []
    const tailLength = kind === 'computer' ? 3 : 6
    const suffix = chars.length > 6 ? chars.slice(-Math.min(tailLength, Math.floor(chars.length / 3))).join('') : ''
    const click = compact ? undefined : onOpen
    const Tag = click ? 'button' : 'span'
    return (
        <Tag
            type={click ? 'button' : undefined}
            onClick={click}
            aria-haspopup={click ? 'dialog' : undefined}
            className={`session-operation ${compact ? 'gap-1' : 'session-operation-dock gap-1.5'}`}
            data-operation={kind}
            data-paused={!visible || undefined}
            role={click ? undefined : compact ? 'img' : 'status'}
            aria-label={compact || detail ? label : undefined}
            title={compact || detail ? label : undefined}
        >
            <svg aria-hidden="true" className={compact ? 'size-4' : 'size-[17px] shrink-0'} viewBox="0 0 24 24"
                fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {kind === 'remote' ? <RemoteGlyph animate={visible} /> : kind === 'browser' ? <>
                    <circle cx="12" cy="12" r="9.5" />
                    <path d="M2.5 12h19" />
                    <ellipse className="operation-meridian" cx="12" cy="12" rx="5" ry="9.5" />
                </> : <>
                    <rect x="2" y="3" width="20" height="14" rx="2.4" />
                    <path d="M12 17v4m-4 0h8" />
                    <path className="operation-pointer" fill="currentColor" strokeWidth="1"
                        d="m9 6 7 4-3 1 1.8 2.5-1.5 1-1.8-2.7L10 14Z" />
                </>}
            </svg>
            {compact ? t(`session.operation.compact.${kind}`) : suffix ? (
                <span className="inline-flex min-w-0">
                    <span className="truncate">{label.slice(0, -suffix.length)}</span>
                    <span className="max-w-[40%] shrink-0 overflow-hidden">{suffix}</span>
                </span>
            ) : <span className="truncate">{label}</span>}
        </Tag>
    )
}
