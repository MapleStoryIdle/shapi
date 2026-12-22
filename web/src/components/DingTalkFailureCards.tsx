import { useEffect, useReducer } from 'react'
import type { DingTalkFailure } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { SessionDetailStatusNotice } from '@/components/SessionDetailStatusNotice'
import { useDingTalkDelivery } from '@/hooks/queries/useDingTalkDelivery'
import { useTranslation } from '@/lib/use-translation'

export function DingTalkFailureCards({ api, sessionId }: { api: ApiClient; sessionId: string }) {
    const { t, locale } = useTranslation()
    const { status, resend } = useDingTalkDelivery(api, sessionId)
    const [, refresh] = useReducer(n => n + 1, 0)
    const now = Date.now()
    const failures = status?.failures ?? []
    // One wake-up at the next cooldown or expiry, never a polling loop.
    const next = Math.min(...failures.flatMap(item => [item.retryAt, item.expiresAt]).filter(at => at > now))
    useEffect(() => {
        if (!Number.isFinite(next)) return
        const timer = setTimeout(refresh, Math.max(1, next - Date.now()))
        return () => clearTimeout(timer)
    }, [next])

    if (!status?.binding) return null
    const last = status.delivery
    const cards: Array<Omit<DingTalkFailure, 'ticket'> & { ticket?: string }> = [...failures]
    if (last && (last.state === 'failed' || last.state === 'unknown')
        && !cards.some(item => item.delivery.at === last.at)) {
        cards.push({ delivery: last, ticket: undefined, expiresAt: 0, retryAt: 0 })
    }
    if (!cards.length) return null
    const label = (key: string) => t('session.dingtalk.delivery.' + key)
    return (
        <div className="space-y-2 px-3 py-2">
            {cards.map(({ ticket, delivery, expiresAt, retryAt }) => {
                const unknown = delivery.state === 'unknown'
                const current = ticket && resend.variables === ticket
                const busy = Boolean(current && resend.isPending)
                const expired = expiresAt <= now
                const cooling = retryAt > now
                const detail = [
                    status.binding?.name,
                    new Date(delivery.at).toLocaleTimeString(locale),
                    delivery.reason && label(delivery.reason),
                    delivery.retries > 0 && t('session.dingtalk.delivery.retries', { count: delivery.retries }),
                    expired && label('unavailable'),
                    !expired && unknown && label('duplicate'),
                    current && resend.isError && label('retryError')
                ].filter(Boolean).join(' · ')
                return (
                    <SessionDetailStatusNotice
                        key={ticket ?? delivery.at}
                        tone={unknown ? 'warning' : 'error'}
                        title={label(unknown ? 'unknownTitle' : 'failureTitle')}
                        detail={detail}
                        action={ticket && !expired ? {
                            label: label(busy ? 'sending' : cooling ? 'cooldown' : 'resend'),
                            busy,
                            disabled: cooling || resend.isPending,
                            onClick: () => resend.mutate(ticket)
                        } : undefined}
                    />
                )
            })}
        </div>
    )
}
