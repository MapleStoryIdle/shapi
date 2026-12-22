import { SessionThinkingIndicator } from './SessionThinkingIndicator'

/** One transient activity indicator in the thread, never in the composer. */
export function ThreadThinkingMessage(props: {
    running: boolean
    waitingForUser?: boolean
    /** A Process row already represents the current turn's live activity. */
    hasProcess?: boolean
    label?: string
    startedAt?: number | null
}) {
    // Only a task-owned timestamp is meaningful across navigation.
    const startedAt = typeof props.startedAt === 'number' && Number.isFinite(props.startedAt)
        && props.startedAt > 0 && props.startedAt <= Date.now() ? props.startedAt : null
    if (!props.running || props.waitingForUser || props.hasProcess) return null
    return (
        <div className="w-full min-w-0 shrink-0 px-2" data-testid="thread-thinking-message">
            <SessionThinkingIndicator
                label={props.label}
                startedAt={startedAt}
                showElapsed={startedAt !== null}
            />
        </div>
    )
}
